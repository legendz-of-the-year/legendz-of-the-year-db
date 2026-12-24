// Banco de testes: Postgres em memória (PGlite) com todas as migrações de supabase/migrations.
// Nada aqui toca no dev nem na produção. Cada teste roda numa transação desfeita no fim.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';

const ler = caminho => readFileSync(new URL(caminho, import.meta.url), 'utf8');
const MIGRACOES = new URL('../supabase/migrations/', import.meta.url);

export async function criarBanco() {
  const pg = await PGlite.create();
  await pg.exec(ler('./supabase.sql'));
  for (const arquivo of readdirSync(MIGRACOES).filter(a => a.endsWith('.sql')).sort()) {
    // pg_net e pg_cron não existem no PGlite: quem responde é o testes/supabase.sql
    const sql = readFileSync(new URL(arquivo, MIGRACOES), 'utf8').replace(/^create extension .*$/gm, '');
    try { await pg.exec(sql); } catch (e) { throw new Error(`${arquivo}: ${e.message}`, { cause: e }); }
  }
  return pg;
}

// Liga o banco ao arquivo de teste e devolve os atalhos.
export function usarBanco() {
  let pg, poll, contador = 0;
  beforeAll(async () => {
    pg = await criarBanco();
    poll = (await pg.query("select id from public.polls where linha = 'Marvel Legends' and ano = 2026")).rows[0].id;
  });
  afterAll(() => pg?.close());
  beforeEach(async () => {
    await pg.exec('begin');
    await datas("now() - interval '1 day'", "now() + interval '1 day'");
  });
  afterEach(() => pg.exec('rollback'));

  const linhas = async (sql, args) => (await pg.query(sql, args)).rows;
  const valor = async (sql, args) => Object.values((await linhas(sql, args))[0] ?? {})[0];

  // abre/encerra são expressões SQL (ex.: "now() - interval '1 day'")
  const datas = (abre, encerra) =>
    pg.exec(`update public.polls set abre_em = ${abre}, encerra_em = ${encerra}, resultado_em = null where id = ${poll}`);
  const encerrar = () => datas("now() - interval '2 days'", 'now()');

  // Roda como visitante ('anon'), Edge Function ('service_role') ou pessoa logada (uuid).
  // O savepoint deixa a transação do teste viva quando o banco recusa.
  async function como(quem, fn) {
    const papel = quem === 'anon' || quem === 'service_role' ? quem : 'authenticated';
    const ponto = `p${++contador}`;
    await pg.exec(`savepoint ${ponto}`);
    try {
      await pg.query("select set_config('request.jwt.claim.sub', $1, true)", [papel === 'authenticated' ? quem : '']);
      await pg.exec(`set local role ${papel}`);
      const r = await fn();
      await pg.exec("reset role; select set_config('request.jwt.claim.sub', '', true)");
      return r;
    } catch (e) {
      await pg.exec(`rollback to savepoint ${ponto}`);
      throw e;
    }
  }

  // Chama uma função do banco como a pessoa: rpc(ana, 'meu_voto', poll)
  const rpc = (quem, nome, ...args) =>
    como(quem, () => valor(`select public.${nome}(${args.map((_, i) => `$${i + 1}`).join(', ')})`, args));

  async function pessoa({ email, apelido = 'Fulano', perfil = true, confirmado = true, aviso = false, lembrete = false, criada = 'now()' } = {}) {
    const id = await valor(
      `insert into auth.users (email, email_confirmed_at, created_at) values ($1, case when $2 then now() end, ${criada}) returning id`,
      [email ?? `pessoa${++contador}@exemplo.test`, confirmado]);
    if (perfil) {
      await pg.query('insert into public.perfis (user_id, apelido, avisar_abertura, lembrete_aceito_em) values ($1, $2, $3, case when $4 then now() end)',
        [id, apelido, aviso || lembrete, lembrete]);
    }
    return id;
  }
  async function admin(papel = 'dono') {
    const id = await pessoa({ apelido: 'Gestor' });
    await pg.query('insert into public.admins (user_id, papel) values ($1, $2)', [id, papel]);
    return id;
  }

  // ids votáveis: 'figure' | 'baf' | 'roleplay' | 'wave' | 'pack'
  async function ids(tipo, n = 1) {
    const sql = tipo === 'wave' || tipo === 'pack'
      ? "select id from public.colecoes where tipo = $1 and ativa and ano = 2026 order by id limit $2"
      : "select id from public.figures where item_type = $1 and ativa and ano = 2026 order by id limit $2";
    const r = (await linhas(sql, [tipo, n])).map(l => Number(l.id));
    if (r.length < n) throw new Error(`só há ${r.length} de ${tipo}`);
    return r;
  }
  const votar = (quem, escolhas) => rpc(quem, 'salvar_voto', poll, escolhas);

  return {
    get pg() { return pg; }, get poll() { return poll; },
    linhas, valor, datas, encerrar, como, rpc, pessoa, admin, ids, votar,
  };
}

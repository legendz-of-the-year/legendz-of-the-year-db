import { describe, expect, test } from 'vitest';
import { usarBanco } from './banco.js';

const b = usarBanco();
const negado = { code: '42501' };
const FECHADAS = ['voto_controle', 'admins', 'auditoria', 'votos_anulados', 'locais', 'lembretes'];

describe('permissões das tabelas', () => {
  test('visitante e conta comum não têm escrita em nada, fora o próprio perfil', async () => {
    const r = await b.linhas(`select r.papel, c.relname as tabela, p.acao
      from pg_class c
      cross join (values ('anon'), ('authenticated')) r (papel)
      cross join (values ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) p (acao)
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v') and has_table_privilege(r.papel, c.oid, p.acao)
      order by 1, 2, 3`);
    expect(r).toEqual([
      { papel: 'authenticated', tabela: 'perfis', acao: 'INSERT' },
      { papel: 'authenticated', tabela: 'perfis', acao: 'UPDATE' },
    ]);
  });

  test('toda tabela tem RLS ligado', async () => {
    expect(await b.linhas(`select relname from pg_class
      where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity`)).toEqual([]);
  });

  test('tabela nova já nasce sem escrita', async () => {
    await b.pg.exec('create table public.futura (id int)');
    for (const papel of ['anon', 'authenticated']) {
      expect(await b.valor("select has_table_privilege($1, 'public.futura', 'INSERT, UPDATE, DELETE')", [papel])).toBe(false);
    }
  });

  test('tabelas internas não podem nem ser lidas', async () => {
    const ana = await b.pessoa();
    for (const quem of ['anon', ana]) {
      for (const t of FECHADAS) await expect(b.como(quem, () => b.pg.query(`select * from public.${t}`)), t).rejects.toMatchObject(negado);
      await expect(b.como(quem, () => b.pg.query('select * from privado.classificacao'))).rejects.toMatchObject(negado);
      await expect(b.como(quem, () => b.pg.query('select * from privado.lembrete_pendente'))).rejects.toMatchObject(negado);
    }
  });
});

describe('voto', () => {
  test('não dá para gravar, mudar nem apagar voto direto na tabela', async () => {
    const ana = await b.pessoa(), [f] = await b.ids('figure');
    await b.votar(ana, { top10: [f] });
    for (const sql of [
      `insert into public.ballots (poll_id) values (${b.poll})`,
      'update public.ballot_escolhas set pontos = 1000',
      'delete from public.ballots',
      `insert into public.ballot_items (ballot_id, figure_id, posicao) select id, ${f}, 1 from public.ballots`,
    ]) await expect(b.como(ana, () => b.pg.query(sql)), sql).rejects.toMatchObject(negado);
  });

  test('cada pessoa só lê o próprio voto', async () => {
    const ana = await b.pessoa(), bia = await b.pessoa(), [f1, f2] = await b.ids('figure', 2);
    await b.votar(ana, { top10: [f1] });
    await b.votar(bia, { top10: [f2] });
    expect(await b.como(ana, () => b.linhas('select user_id from public.ballots'))).toEqual([{ user_id: ana }]);
    expect(await b.como(ana, () => b.linhas('select figure_id::int as f from public.ballot_escolhas'))).toEqual([{ f: f1 }]);
    await expect(b.como('anon', () => b.pg.query('select * from public.ballots'))).rejects.toMatchObject(negado);
  });
});

describe('perfil', () => {
  const lerPerfis = quem => b.como(quem, () => b.linhas('select user_id from public.perfis'));

  test('cada pessoa só vê, cria e altera o próprio perfil', async () => {
    const ana = await b.pessoa(), bia = await b.pessoa({ apelido: 'Bia' }), nova = await b.pessoa({ perfil: false });
    expect(await lerPerfis(ana)).toEqual([{ user_id: ana }]);
    await expect(lerPerfis('anon')).rejects.toMatchObject(negado);
    await b.como(ana, () => b.pg.query("update public.perfis set apelido = 'Invadido'"));
    expect(await b.valor('select apelido from public.perfis where user_id = $1', [bia])).toBe('Bia');
    await expect(b.como(ana, () => b.pg.query("insert into public.perfis (user_id, apelido) values ($1, 'Falso')", [nova]))).rejects.toMatchObject(negado);
    await b.como(nova, () => b.pg.query("insert into public.perfis (user_id, apelido) values ($1, 'Nova')", [nova]));
    expect(await lerPerfis(nova)).toHaveLength(1);
  });

  test('regra do apelido: a tabela e apelido_disponivel concordam', async () => {
    const ana = await b.pessoa();
    const casos = {
      'Zé': true, 'José da Silva': true, "D'Ávila": true, 'João-Pedro_99.': true, ['a'.repeat(30)]: true,
      'a': false, ['a'.repeat(31)]: false, ' Ana': false, 'Ana ': false, 'Ana  Lima': false, '<b>Ana</b>': false, 'a@b.com': false, '': false, 'Ana 💥': false,
    };
    for (const [apelido, ok] of Object.entries(casos)) {
      expect(await b.rpc(ana, 'apelido_disponivel', apelido), apelido).toBe(ok);
      const gravar = b.como(ana, () => b.pg.query('update public.perfis set apelido = $2 where user_id = $1', [ana, apelido]));
      if (ok) await gravar; else await expect(gravar, apelido).rejects.toMatchObject({ code: '23514' });
    }
  });

  test('apelido repetido é permitido', async () => {
    await b.pessoa({ apelido: 'Logan' });
    await b.pessoa({ apelido: 'Logan' });
    expect(await b.valor("select count(*)::int from public.perfis where apelido = 'Logan'")).toBe(2);
  });

  test('foto: só na própria pasta', async () => {
    const ana = await b.pessoa(), bia = await b.pessoa();
    const subir = (quem, nome) => b.como(quem, () => b.pg.query("insert into storage.objects (bucket_id, name) values ('avatares', $1)", [nome]));
    await subir(ana, `${ana}/foto.webp`);
    await expect(subir(ana, `${bia}/foto.webp`)).rejects.toMatchObject(negado);
    await expect(subir('anon', `${ana}/foto.webp`)).rejects.toMatchObject(negado);
    await b.como(bia, () => b.pg.query('delete from storage.objects'));
    expect(await b.valor('select count(*)::int from storage.objects')).toBe(1);
    await expect(b.como(ana, () => b.pg.query('update public.perfis set avatar_path = $2 where user_id = $1', [ana, `${bia}/foto.webp`]))).rejects.toMatchObject({ code: '23514' });
  });

  test('excluir a conta leva junto perfil, voto e localização, só da própria pessoa', async () => {
    const ana = await b.pessoa(), bia = await b.pessoa(), top10 = await b.ids('figure');
    for (const p of [ana, bia]) { await b.votar(p, { top10 }); await b.rpc(p, 'registrar_local', 'BR', 'SP', 'São Paulo'); }
    await b.rpc(ana, 'excluir_minha_conta');
    for (const t of ['perfis', 'ballots', 'locais', 'voto_controle']) {
      expect(await b.linhas(`select user_id from public.${t}`), t).toEqual([{ user_id: bia }]);
    }
    await expect(b.rpc('anon', 'excluir_minha_conta')).rejects.toMatchObject(negado);
  });
});

describe('funções internas', () => {
  test('envio de e-mails: só a Edge Function chama', async () => {
    const ana = await b.pessoa();
    for (const quem of ['anon', ana]) {
      for (const sql of ['select * from public.aviso_reservar(10)', "select public.aviso_desfazer('{}')", 'select public.aviso_disparar()',
        `select * from public.lembrete_reservar(${b.poll}, 10)`, `select public.lembrete_desfazer(${b.poll}, '{}')`]) {
        await expect(b.como(quem, () => b.pg.query(sql)), sql).rejects.toMatchObject(negado);
      }
    }
  });

  test('visitante só pode chamar voto_publico entre as funções que leem ou mudam dados de pessoas', async () => {
    const r = await b.linhas(`select proname from pg_proc where pronamespace = 'public'::regnamespace and prosecdef
      and prorettype <> 'trigger'::regtype and has_function_privilege('anon', oid, 'EXECUTE') order by 1`);
    // minha_cedula_aberta só responde sobre a cédula de quem está logado: para visitante é sempre falso
    expect(r.map(f => f.proname)).toEqual(['minha_cedula_aberta', 'voto_publico']);
  });
});

describe('país e estado', () => {
  const local = uid => b.linhas('select pais, uf, estado from public.locais where user_id = $1', [uid]);

  test('grava só o de quem está logado', async () => {
    const ana = await b.pessoa();
    await b.rpc(ana, 'registrar_local', 'BR', 'SP', ' São Paulo ');
    expect(await local(ana)).toEqual([{ pais: 'BR', uf: 'SP', estado: 'São Paulo' }]);
    await expect(b.rpc('anon', 'registrar_local', 'BR', null, null)).rejects.toMatchObject(negado);
  });

  test('ignora país desconhecido ou inválido e limpa estado estranho', async () => {
    const ana = await b.pessoa();
    for (const pais of ['XX', 'br', 'BRA', '', null]) await b.rpc(ana, 'registrar_local', pais, null, null);
    expect(await local(ana)).toEqual([]);
    await b.rpc(ana, 'registrar_local', 'PT', 'lisboa', '<script>');
    expect(await local(ana)).toEqual([{ pais: 'PT', uf: null, estado: null }]);
  });

  test('só regrava depois de 12 horas', async () => {
    const ana = await b.pessoa();
    await b.rpc(ana, 'registrar_local', 'BR', 'SP', 'São Paulo');
    await b.rpc(ana, 'registrar_local', 'BR', 'RJ', 'Rio de Janeiro');
    expect(await local(ana)).toMatchObject([{ uf: 'SP' }]);
    await b.pg.exec("update public.locais set atualizado_em = now() - interval '13 hours'");
    await b.rpc(ana, 'registrar_local', 'BR', 'RJ', 'Rio de Janeiro');
    expect(await local(ana)).toMatchObject([{ uf: 'RJ' }]);
  });
});

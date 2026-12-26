import { describe, expect, test } from 'vitest';
import { usarBanco } from './banco.js';

const b = usarBanco();
const reservar = (limite = 49) => b.como('service_role', () => b.linhas('select user_id, email from public.aviso_reservar($1)', [limite]));
const reservarLembrete = (limite = 49) => b.como('service_role', () => b.linhas('select user_id from public.lembrete_reservar($1, $2)', [b.poll, limite]));
const chamadas = () => b.valor('select count(*)::int from net.chamadas');

describe('aviso de abertura', () => {
  test('vai uma vez só, e só para quem pediu', async () => {
    const ana = await b.pessoa({ aviso: true });
    await b.pessoa();
    expect((await reservar()).map(r => r.user_id)).toEqual([ana]);
    expect(await reservar()).toEqual([]);
    await b.como('service_role', () => b.pg.query('select public.aviso_desfazer($1)', [[ana]]));
    expect(await reservar()).toHaveLength(1);
  });

  test('não sai antes da abertura nem depois do fim', async () => {
    await b.pessoa({ aviso: true });
    await b.datas("now() + interval '1 second'", "now() + interval '1 day'");
    expect(await reservar()).toEqual([]);
    await b.encerrar();
    expect(await reservar()).toEqual([]);
  });

  test('o agendador só chama a função com votação aberta, alguém esperando e tudo configurado', async () => {
    const disparar = () => b.pg.query('select public.aviso_disparar()');
    await disparar();
    expect(await chamadas()).toBe(0);                 // ninguém esperando
    await b.pessoa({ aviso: true });
    await disparar();
    expect(await chamadas()).toBe(0);                 // sem endereço e segredo no Vault
    await b.pg.exec("insert into vault.decrypted_secrets values ('aviso_url', 'https://f.test/aviso'), ('aviso_segredo', 's3')");
    await b.datas("now() + interval '1 hour'", "now() + interval '1 day'");
    await disparar();
    expect(await chamadas()).toBe(0);                 // ainda não abriu
    await b.datas('now()', "now() + interval '1 day'");
    await disparar();
    expect(await b.linhas('select url, headers from net.chamadas')).toMatchObject([{ url: 'https://f.test/aviso', headers: { 'x-aviso-segredo': 's3' } }]);
  });
});

describe('lembrete a quem não votou', () => {
  test('só para quem aceitou o texto do lembrete, confirmou o e-mail e não votou', async () => {
    const ana = await b.pessoa({ lembrete: true }), votou = await b.pessoa({ lembrete: true }), anulada = await b.pessoa({ lembrete: true });
    await b.pessoa({ aviso: true });                       // aceitou só o aviso de abertura
    await b.pessoa({ lembrete: true, confirmado: false });
    const top10 = await b.ids('figure');
    await b.votar(votou, { top10 });
    await b.pg.query("insert into public.votos_anulados (poll_id, user_id, motivo) values ($1, $2, 'teste')", [b.poll, anulada]);
    const dono = await b.admin();
    expect(await b.rpc(dono, 'admin_lembrete_previa', b.poll)).toEqual({ aberta: true, pendentes: 1, ja_enviados: 0 });
    expect(await b.rpc(dono, 'admin_lembrete_iniciar', b.poll)).toBe(1);
    expect(await reservarLembrete()).toEqual([{ user_id: ana }]);
    expect(await reservarLembrete()).toEqual([]);          // no máximo um por pessoa
    expect(await b.rpc(dono, 'admin_lembrete_previa', b.poll)).toEqual({ aberta: true, pendentes: 0, ja_enviados: 1 });
    await b.como('service_role', () => b.pg.query('select public.lembrete_desfazer($1, $2)', [b.poll, [ana]]));
    expect(await reservarLembrete()).toHaveLength(1);
  });

  test('com a votação fechada não envia', async () => {
    const dono = await b.admin();
    await b.pessoa({ lembrete: true });
    await b.encerrar();
    await expect(b.rpc(dono, 'admin_lembrete_iniciar', b.poll)).rejects.toThrow('não está aberta');
    expect(await reservarLembrete()).toEqual([]);
  });

  test('no máximo 49 por vez, mesmo pedindo mais', async () => {
    for (let i = 0; i < 51; i++) await b.pessoa({ lembrete: true });
    expect(await reservarLembrete(1000)).toHaveLength(49);
    expect(await reservarLembrete(1000)).toHaveLength(2);
  });

  test('desmarcar o aviso apaga o aceite, e a hora do aceite é sempre a do banco', async () => {
    const ana = await b.pessoa();
    const aceite = () => b.linhas('select lembrete_aceito_em = now() as agora, lembrete_aceito_em is null as vazio from public.perfis where user_id = $1', [ana]);
    const mudar = sql => b.como(ana, () => b.pg.query(`update public.perfis set ${sql}`));
    await mudar("avisar_abertura = true, lembrete_aceito_em = '2000-01-01'");
    expect(await aceite()).toEqual([{ agora: true, vazio: false }]);
    await mudar("apelido = 'Outro'");
    expect(await aceite()).toEqual([{ agora: true, vazio: false }]);
    await mudar('avisar_abertura = false');
    expect(await aceite()).toEqual([{ agora: null, vazio: true }]);
  });
});

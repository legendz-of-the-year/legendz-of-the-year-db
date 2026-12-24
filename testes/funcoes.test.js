// Edge Functions com banco e Resend simulados: nenhum e-mail sai de verdade.
import { beforeEach, describe, expect, test, vi } from 'vitest';

const JWT = 'Bearer aaa.bbb.ccc';
const pessoas = (n, inicio = 0) => Array.from({ length: n }, (_, i) => ({ user_id: `u${String(inicio + i).padStart(4, '0')}`, email: `p${inicio + i}@exemplo.test`, apelido: null }));
let env, emails, chamadas, lotes, votacao, respostaResend, iniciar;

const json = (corpo, status = 200) => new Response(JSON.stringify(corpo), { status });

async function carregar(nome) {
  let atender;
  vi.stubGlobal('Deno', { env: { get: k => env[k] }, serve: fn => { atender = fn; } });
  vi.resetModules();
  await import(`../supabase/functions/${nome}/index.ts`);
  return atender;
}

beforeEach(() => {
  env = { SUPABASE_URL: 'https://banco.test', SUPABASE_SERVICE_ROLE_KEY: 'chave-servico', SUPABASE_ANON_KEY: 'chave-anon', RESEND_API_KEY: 'chave-resend', AVISO_SEGREDO: 'segredo' };
  emails = []; chamadas = []; lotes = [];
  votacao = [{ encerra_em: '2027-02-01T03:00:00Z', resultado_em: '2027-02-01T03:00:00Z' }];
  respostaResend = () => json({ id: 'x' });
  iniciar = () => json(1);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    if (url === 'https://api.resend.com/emails') {
      emails.push({ ...JSON.parse(init.body), chave: init.headers['Idempotency-Key'] });
      return respostaResend(emails.length);
    }
    const caminho = url.replace('https://banco.test/rest/v1/', '');
    const corpo = init.body ? JSON.parse(init.body) : null;
    chamadas.push({ caminho, corpo, headers: init.headers });
    if (caminho.startsWith('polls?')) return json(votacao);
    if (caminho === 'rpc/admin_lembrete_iniciar') return iniciar();
    if (/_reservar$/.test(caminho)) return json(lotes.shift() ?? []);
    if (/_desfazer$/.test(caminho)) return new Response(null, { status: 204 });
    throw new Error(`chamada inesperada: ${url}`);
  }));
});
const desfeitas = () => chamadas.filter(c => /_desfazer$/.test(c.caminho)).map(c => c.corpo.p_ids);

describe('aviso-abertura', () => {
  const pedir = async ({ segredo = 'segredo', corpo = {}, method = 'POST' } = {}) => {
    const r = await (await carregar('aviso-abertura'))(new Request('https://f.test', {
      method, headers: { 'x-aviso-segredo': segredo }, body: method === 'POST' ? JSON.stringify(corpo) : undefined }));
    return { status: r.status, corpo: await r.json() };
  };

  test('sem o segredo certo não faz nada', async () => {
    lotes = [pessoas(1)];
    for (const segredo of ['', 'errado', 'segredo2']) expect((await pedir({ segredo })).status).toBe(401);
    env.AVISO_SEGREDO = '';
    expect((await pedir({ segredo: '' })).status).toBe(401);
    expect((await pedir({ method: 'GET' })).status).toBe(405);
    expect([emails.length, chamadas.length]).toEqual([0, 0]);
  });

  test('sem a chave do Resend não reserva ninguém', async () => {
    env.RESEND_API_KEY = '';
    expect((await pedir()).status).toBe(503);
    expect(chamadas).toEqual([]);
  });

  test('manda em cópia oculta, um e-mail por lote, com as datas do banco', async () => {
    lotes = [pessoas(49), pessoas(3, 49)];
    votacao[0].resultado_em = '2027-02-05T03:00:00Z';
    expect(await pedir()).toEqual({ status: 200, corpo: { enviados: 52 } });
    expect(emails.map(e => e.bcc.length)).toEqual([49, 3]);
    expect(emails[0].to).toEqual(['aviso@marvellegends.com.br']);
    expect(emails[0].to.length + emails[0].bcc.length).toBeLessThanOrEqual(50); // limite do Resend
    expect(JSON.stringify([emails[0].html, emails[0].text, emails[0].subject])).not.toContain('@exemplo.test');
    for (const parte of [emails[0].html, emails[0].text]) {
      expect(parte).toContain('votar até 31/01/2027');
      expect(parte).toContain('resultado sai em 05/02/2027');
    }
  });

  test('a mesma lista gera a mesma chave (o Resend não manda em dobro); outra lista, outra chave', async () => {
    lotes = [pessoas(2)]; await pedir();
    lotes = [pessoas(2).reverse()]; await pedir();
    lotes = [pessoas(3)]; await pedir();
    const [a, b, c] = emails.map(e => e.chave);
    expect(a).toBe(b);
    expect(c).not.toBe(a);
  });

  test('sem votação aberta não reserva nem envia', async () => {
    votacao = []; lotes = [pessoas(1)];
    expect((await pedir()).corpo.enviados).toBe(0);
    expect(emails).toEqual([]);
    expect(lotes).toHaveLength(1);
  });

  test('falha no envio devolve só o lote que falhou para a fila', async () => {
    lotes = [pessoas(2), pessoas(2, 2), pessoas(2, 4)];
    respostaResend = n => (n === 2 ? json({}, 500) : json({}));
    expect(await pedir()).toMatchObject({ status: 502, corpo: { enviados: 2 } });
    expect(desfeitas()).toEqual([['u0002', 'u0003']]);
    expect(emails).toHaveLength(2);
  });

  test('envio de teste vai só para o endereço pedido e não marca ninguém', async () => {
    expect((await pedir({ corpo: { teste_para: 'teste@exemplo.test' } })).corpo).toEqual({ teste: true, enviados: 1 });
    expect(emails.map(e => e.bcc)).toEqual([['teste@exemplo.test']]);
    expect(chamadas.some(c => c.caminho.startsWith('rpc/'))).toBe(false);
  });
});

describe('lembrete-voto', () => {
  const pedir = async ({ token = JWT, corpo = { poll_id: 1 }, method = 'POST', origem = 'https://marvellegends.com.br' } = {}) => {
    const r = await (await carregar('lembrete-voto'))(new Request('https://f.test', {
      method, headers: { Authorization: token, Origin: origem }, body: method === 'POST' ? JSON.stringify(corpo) : undefined }));
    return { status: r.status, headers: r.headers, corpo: await r.json().catch(() => null) };
  };

  test('pedido sem login ou com votação inválida não chega ao banco', async () => {
    for (const token of ['', 'Bearer x', 'Basic aaa.bbb.ccc']) expect((await pedir({ token })).status).toBe(401);
    for (const poll_id of [undefined, 0, -1, 1.5, '1']) expect((await pedir({ corpo: { poll_id } })).status).toBe(400);
    expect(chamadas).toEqual([]);
  });

  test('quem autoriza é o banco, com o login de quem clicou', async () => {
    lotes = [pessoas(1)];
    iniciar = () => json({ code: '42501' }, 403);
    expect((await pedir()).status).toBe(403);
    expect(chamadas.map(c => c.caminho)).toEqual(['rpc/admin_lembrete_iniciar']);
    expect(chamadas[0].headers).toMatchObject({ Authorization: JWT, apikey: 'chave-anon' });
    iniciar = () => json({ code: 'P0001', message: 'A votação não está aberta.' }, 400);
    expect(await pedir()).toMatchObject({ status: 400, corpo: { erro: 'A votação não está aberta.' } });
    expect(emails).toEqual([]);
  });

  test('envia em cópia oculta com o último dia de voto', async () => {
    lotes = [pessoas(49), pessoas(1, 49)];
    expect(await pedir()).toMatchObject({ status: 200, corpo: { enviados: 50 } });
    expect(emails.map(e => e.bcc.length)).toEqual([49, 1]);
    expect(emails[0].text).toContain('até 31/01/2027');
    expect(emails[0].text + emails[0].html).not.toContain('@exemplo.test');
  });

  test('recusa do Resend desfaz a reserva', async () => {
    lotes = [pessoas(2)];
    respostaResend = () => json({}, 422);
    expect((await pedir()).status).toBe(502);
    expect(desfeitas()).toEqual([['u0000', 'u0001']]);
  });

  test('na dúvida (erro 5xx ou rede) mantém a reserva: melhor ninguém receber dois', async () => {
    for (const falha of [() => json({}, 500), () => { throw new Error('rede'); }]) {
      lotes = [pessoas(2)]; respostaResend = falha;
      expect((await pedir()).status).toBe(502);
    }
    expect(desfeitas()).toEqual([]);
  });

  test('só o site pode chamar pelo navegador', async () => {
    const liberado = async origem => (await pedir({ method: 'OPTIONS', origem })).headers.get('Access-Control-Allow-Origin');
    expect(await liberado('https://marvellegends.com.br')).toBe('https://marvellegends.com.br');
    expect(await liberado('https://outro.test')).toBeNull();
  });
});

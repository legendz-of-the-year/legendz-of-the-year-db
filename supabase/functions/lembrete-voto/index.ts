// Edge Function lembrete-voto (23/12/2026): lembra por e-mail quem aceitou aviso e ainda não votou.
// Chamada pelo módulo gerencial, com o login de quem clicou. Quem autoriza é o BANCO: admin_lembrete_iniciar
// confere, com o token da pessoa, se ela é dona do módulo e se a votação está aberta (migração 037).
// Mesmo padrão da aviso-abertura: Resend, inscritos em Cco, 1 e-mail para cada 49 pessoas.
// Deploy sem verificação de JWT no gateway (a conferência é feita aqui, no banco):
//   supabase functions deploy lembrete-voto --no-verify-jwt --use-api --project-ref <ref>
// Secrets: RESEND_API_KEY; opcionais AVISO_REMETENTE, AVISO_PARA, SITE_URL e
// ORIGENS (outros endereços do site que podem chamar, separados por vírgula).

const env = (k: string) => Deno.env.get(k) ?? '';
const SITE = (env('SITE_URL') || 'https://marvellegends.com.br').replace(/\/$/, '');
const REMETENTE = env('AVISO_REMETENTE') || 'Marvel Legends do Ano <aviso@marvellegends.com.br>';
const PARA = env('AVISO_PARA') || (REMETENTE.match(/<([^>]+)>/)?.[1] ?? REMETENTE);
const POR_EMAIL = 49;                 // + o "Para" = 50, limite do Resend
const ASSUNTO = 'Falta o seu voto nas melhores Marvel Legends do ano';
const ORIGENS = ['https://marvellegends.com.br', 'https://www.marvellegends.com.br', 'http://localhost:5173', 'http://localhost:8787',
  ...env('ORIGENS').split(',').map(o => o.trim()).filter(Boolean)];

function cors(req: Request): Record<string, string> {
  const o = req.headers.get('Origin') ?? '';
  return {
    'Vary': 'Origin',
    ...(ORIGENS.includes(o) && {
      'Access-Control-Allow-Origin': o,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    }),
  };
}

// chave de serviço (reservar/desfazer)
async function banco(caminho: string, init: RequestInit = {}) {
  const chave = env('SUPABASE_SERVICE_ROLE_KEY');
  const h: Record<string, string> = { apikey: chave, 'Content-Type': 'application/json' };
  if (chave.startsWith('eyJ')) h.Authorization = `Bearer ${chave}`;
  const r = await fetch(`${env('SUPABASE_URL')}/rest/v1/${caminho}`, { ...init, headers: h });
  if (!r.ok) throw new Error(`banco ${caminho}: ${r.status} ${await r.text()}`);
  return r.status === 204 ? null : r.json();
}

// token de quem clicou: o banco responde se pode
const iniciar = (token: string, poll: number) =>
  fetch(`${env('SUPABASE_URL')}/rest/v1/rpc/admin_lembrete_iniciar`, {
    method: 'POST',
    headers: { apikey: env('SUPABASE_ANON_KEY'), Authorization: token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_poll_id: poll }),
  });

async function hash(t: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  return 'lembrete-' + [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

// encerra_em 01/02 00:00 = último dia 31/01 (Brasília)
const dataBR = (s: number | string) => new Date(s).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

function email(fim: string) {
  const ate = `A votação vai até ${fim}. Leva poucos minutos e você pode mudar o voto até o fim.`;
  const html = `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#0b0c10;font-family:Arial,Helvetica,sans-serif;color:#f2f3f5">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0b0c10"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#171a21;border:1px solid #2a2e38;border-top:4px solid #e62429;border-radius:12px">
<tr><td align="center" style="padding:28px 24px 8px"><img src="${SITE}/marca/logo.png" width="260" alt="Marvel Legends do Ano" style="display:block;width:260px;max-width:100%;height:auto"></td></tr>
<tr><td style="padding:8px 28px 4px;font-size:24px;font-weight:bold;text-align:center;color:#f2b705">Falta o seu voto!</td></tr>
<tr><td style="padding:12px 28px;font-size:16px;line-height:1.5">
<p style="margin:0 0 12px">Olá!</p>
<p style="margin:0 0 12px">Você ainda não votou nas melhores Marvel Legends do ano.</p>
<p style="margin:0 0 12px">${esc(ate)}</p></td></tr>
<tr><td align="center" style="padding:8px 28px 28px"><a href="${SITE}/" style="display:inline-block;background:#e62429;color:#ffffff;text-decoration:none;font-weight:bold;font-size:16px;padding:14px 28px;border-radius:10px">Votar agora</a></td></tr>
<tr><td style="padding:16px 28px 24px;border-top:1px solid #2a2e38;font-size:12px;line-height:1.5;color:#9aa0ab">
Você recebeu este e-mail porque pediu avisos da votação no seu perfil. É o único lembrete desta votação.
Para desmarcar, <a href="${SITE}/" style="color:#ffd85a">entre no site</a> e abra o seu perfil.<br>Site de fã, sem vínculo com Hasbro ou Marvel.</td></tr>
</table></td></tr></table></body></html>`;
  const text = `Olá!\n\nVocê ainda não votou nas melhores Marvel Legends do ano. ${ate}\n\nVote em ${SITE}/\n\n` +
    'Você recebeu porque pediu avisos da votação no seu perfil. É o único lembrete desta votação; para desmarcar, entre no site e abra o seu perfil.';
  return { subject: ASSUNTO, html, text };
}

// true = enviado; false = o Resend recusou (pode tentar de novo);
// erro/tempo esgotado/5xx = não dá para saber se saiu: lança, e a reserva fica (melhor ninguém receber dois)
async function resend(cco: string[], fim: string, chave: string) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env('RESEND_API_KEY')}`, 'Content-Type': 'application/json', 'Idempotency-Key': chave },
    body: JSON.stringify({ from: REMETENTE, to: [PARA], bcc: cco, ...email(fim) }),
    signal: AbortSignal.timeout(20000),
  });
  if (r.ok) return true;
  const txt = await r.text();
  if (r.status >= 500) throw new Error(`resend ${r.status} ${txt}`);
  console.error(`resend ${r.status} ${txt}`);
  return false;
}

Deno.serve(async req => {
  const h = cors(req);
  const json = (corpo: unknown, status = 200) =>
    new Response(JSON.stringify(corpo), { status, headers: { ...h, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
  if (req.method !== 'POST') return json({ erro: 'use POST' }, 405);
  const token = req.headers.get('Authorization') ?? '';
  if (!/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return json({ erro: 'não autorizado' }, 401);
  const corpo = await req.json().catch(() => null);
  const poll = corpo?.poll_id;
  if (!Number.isSafeInteger(poll) || poll < 1) return json({ erro: 'votação inválida' }, 400);
  if (!env('RESEND_API_KEY')) return json({ erro: 'O envio de e-mail não está configurado.' }, 503);

  const ini = await iniciar(token, poll);
  if (!ini.ok) {
    const e = await ini.json().catch(() => ({}));
    return ini.status === 401 || ini.status === 403
      ? json({ erro: 'não autorizado' }, 403)
      : json({ erro: e.code === 'P0001' ? e.message : 'Não foi possível iniciar o envio.' }, 400);
  }

  let enviados = 0;
  try {
    const [p] = await banco(`polls?select=encerra_em&id=eq.${poll}`) ?? [];
    const fim = dataBR(Date.parse(p.encerra_em) - 1);
    for (let rodada = 0; rodada < 20; rodada++) { // até 980 por clique; clicar de novo manda para o resto
      const lote: { user_id: string; email: string }[] =
        await banco('rpc/lembrete_reservar', { method: 'POST', body: JSON.stringify({ p_poll_id: poll, p_limite: POR_EMAIL }) });
      if (!lote?.length) break;
      const ids = lote.map(l => l.user_id);
      if (!await resend(lote.map(l => l.email), fim, await hash(`${poll}:${ids.join(',')}`))) {
        await banco('rpc/lembrete_desfazer', { method: 'POST', body: JSON.stringify({ p_poll_id: poll, p_ids: ids }) });
        return json({ enviados, erro: 'O serviço de e-mail recusou o envio. Tente mais tarde.' }, 502);
      }
      enviados += lote.length;
    }
    return json({ enviados });
  } catch (e) {
    console.error(e);
    return json({ enviados, erro: 'O envio parou no meio. Confira a prévia antes de tentar de novo.' }, 502);
  }
});

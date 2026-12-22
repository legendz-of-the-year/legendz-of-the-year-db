// Edge Function aviso-abertura (21/12/2026): e-mail "a votação abriu" pelo Resend.
// Chamada pelo pg_cron de hora em hora (migrações 033/034) com o cabeçalho x-aviso-segredo.
// Um e-mail só, com os inscritos em cópia oculta (Rodrigo, 21/12): o Resend aceita até 50 destinatários
// por e-mail, então vai 1 e-mail para cada 49 pessoas (o "Para" é o próprio remetente). Deploy sem verificação de JWT:
//   supabase functions deploy aviso-abertura --no-verify-jwt
// Secrets da função: RESEND_API_KEY, AVISO_SEGREDO (o mesmo do Vault aviso_segredo);
// opcionais AVISO_REMETENTE e SITE_URL. SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY vêm do próprio Supabase.
// Teste: corpo {"teste_para": "email"} manda um e-mail de exemplo só para esse endereço (não marca ninguém).

const env = (k: string) => Deno.env.get(k) ?? '';
const SITE = (env('SITE_URL') || 'https://marvellegends.com.br').replace(/\/$/, '');
const REMETENTE = env('AVISO_REMETENTE') || 'Marvel Legends do Ano <aviso@marvellegends.com.br>';
const PARA = env('AVISO_PARA') || (REMETENTE.match(/<([^>]+)>/)?.[1] ?? REMETENTE); // "Para" visível
const POR_EMAIL = 49;                 // + o "Para" = 50, limite do Resend
const ASSUNTO = 'A votação das melhores Marvel Legends de 2026 abriu!';

const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });

function igual(a: string, b: string) { // comparação em tempo constante
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}

async function banco(caminho: string, init: RequestInit = {}) {
  const chave = env('SUPABASE_SERVICE_ROLE_KEY');
  const h: Record<string, string> = { apikey: chave, 'Content-Type': 'application/json' };
  if (chave.startsWith('eyJ')) h.Authorization = `Bearer ${chave}`;
  const r = await fetch(`${env('SUPABASE_URL')}/rest/v1/${caminho}`, { ...init, headers: h });
  if (!r.ok) throw new Error(`banco ${caminho}: ${r.status} ${await r.text()}`);
  return r.status === 204 ? null : r.json();
}

// datas sempre do banco, no fuso de Brasília; encerra_em 01/02 00:00 = último dia 31/01
const dataBR = (s: number | string) => new Date(s).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
async function prazo() {
  const [p] = await banco('polls?select=encerra_em,resultado_em&abre_em=lte.now()&encerra_em=gt.now()&order=abre_em.desc&limit=1') ?? [];
  return p ? { fim: dataBR(Date.parse(p.encerra_em) - 1), resultado: p.resultado_em ? dataBR(p.resultado_em) : '' } : null;
}

// mesma lista de pessoas = mesma chave: se a chamada se repetir, o Resend não manda em dobro
async function hash(t: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  return 'aviso-' + [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

function email(p: { fim: string; resultado: string } | null) {
  const ola = 'Olá!';
  const ate = p ? `Você pode votar até ${p.fim}${p.resultado ? `, e o resultado sai em ${p.resultado}` : ''}.` : '';
  const html = `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#0b0c10;font-family:Arial,Helvetica,sans-serif;color:#f2f3f5">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0b0c10"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#171a21;border:1px solid #2a2e38;border-top:4px solid #e62429;border-radius:12px">
<tr><td align="center" style="padding:28px 24px 8px"><img src="${SITE}/marca/logo.png" width="260" alt="Marvel Legends do Ano" style="display:block;width:260px;max-width:100%;height:auto"></td></tr>
<tr><td style="padding:8px 28px 4px;font-size:24px;font-weight:bold;text-align:center;color:#f2b705">A votação abriu!</td></tr>
<tr><td style="padding:12px 28px;font-size:16px;line-height:1.5">
<p style="margin:0 0 12px">${esc(ola)}</p>
<p style="margin:0 0 12px">A votação dos fãs das melhores Marvel Legends de 2026 está aberta. Monte seu Top 10, escolha as piores e a melhor wave, pack, BAF e acessório.</p>
${ate ? `<p style="margin:0 0 12px">${esc(ate)}</p>` : ''}</td></tr>
<tr><td align="center" style="padding:8px 28px 28px"><a href="${SITE}/" style="display:inline-block;background:#e62429;color:#ffffff;text-decoration:none;font-weight:bold;font-size:16px;padding:14px 28px;border-radius:10px">Votar agora</a></td></tr>
<tr><td style="padding:16px 28px 24px;border-top:1px solid #2a2e38;font-size:12px;line-height:1.5;color:#9aa0ab">
Você recebeu este e-mail porque marcou “Me avise por e-mail quando a votação abrir” no seu perfil. É um aviso único.
Para desmarcar, <a href="${SITE}/" style="color:#ffd85a">entre no site</a> e abra o seu perfil.<br>Site de fã, sem vínculo com Hasbro ou Marvel.</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${ola}\n\nA votação dos fãs das melhores Marvel Legends de 2026 está aberta. ${ate}\n\nVote em ${SITE}/\n\n` +
    'Você recebeu porque marcou "Me avise por e-mail quando a votação abrir" no seu perfil. É um aviso único; para desmarcar, entre no site e abra o seu perfil.';
  return { subject: ASSUNTO, html, text };
}

// um e-mail: Para = remetente, Cco = a lista (ninguém vê o e-mail dos outros)
async function resend(cco: string[], p: Awaited<ReturnType<typeof prazo>>, chave: string) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env('RESEND_API_KEY')}`, 'Content-Type': 'application/json', 'Idempotency-Key': chave },
    body: JSON.stringify({ from: REMETENTE, to: [PARA], bcc: cco, ...email(p) }),
  });
  if (!r.ok) throw new Error(`resend ${r.status} ${await r.text()}`);
}

Deno.serve(async req => {
  if (req.method !== 'POST') return json({ erro: 'use POST' }, 405);
  const segredo = env('AVISO_SEGREDO');
  if (!segredo || !igual(req.headers.get('x-aviso-segredo') ?? '', segredo)) return json({ erro: 'não autorizado' }, 401);
  if (!env('RESEND_API_KEY')) return json({ erro: 'RESEND_API_KEY não configurada' }, 503);
  const corpo = await req.json().catch(() => ({}));

  if (typeof corpo.teste_para === 'string' && /^[^\s@]+@[^\s@]+$/.test(corpo.teste_para)) {
    try {
      await resend([corpo.teste_para], await prazo(), crypto.randomUUID());
      return json({ teste: true, enviados: 1 });
    } catch (e) { console.error(e); return json({ erro: String(e) }, 502); }
  }

  const p = await prazo();
  if (!p) return json({ enviados: 0, motivo: 'nenhuma votação aberta' });
  let enviados = 0;
  for (let rodada = 0; rodada < 20; rodada++) { // até 980 por chamada; o resto vai na próxima hora
    const lote: { user_id: string; email: string; apelido: string | null }[] =
      await banco('rpc/aviso_reservar', { method: 'POST', body: JSON.stringify({ p_limite: POR_EMAIL }) });
    if (!lote?.length) break;
    try {
      await resend(lote.map(l => l.email), p, await hash(lote.map(l => l.user_id).sort().join(',')));
      enviados += lote.length;
    } catch (e) {
      console.error(e);
      await banco('rpc/aviso_desfazer', { method: 'POST', body: JSON.stringify({ p_ids: lote.map(l => l.user_id) }) });
      return json({ enviados, erro: 'falha no envio; reserva desfeita' }, 502);
    }
  }
  return json({ enviados });
});

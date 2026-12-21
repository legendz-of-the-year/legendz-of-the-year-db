-- SÓ PRODUÇÃO (ibqdkheypgqbybdqchip). Não é migração: não roda no dev (bmmqokntsjwnlgijkveb).
-- Precisa da migração 032 (coluna resultado_em). Rodar logo depois do "db push" na produção e de novo antes de divulgar (é idempotente).
-- Desfaz a migração 025 (abertura de teste) e apaga qualquer voto de teste.
-- Um único comando (o "supabase db query" não aceita vários): atualiza, apaga e mostra o resultado.
with p as (
  update public.polls
     set abre_em      = '2027-01-01 00:00:00-03',  -- abre 01/01/2027 00:00 (Brasília)
         encerra_em   = '2027-02-01 00:00:00-03',  -- encerra no fim do dia 31/01/2027 (migração 029)
         resultado_em = '2027-02-01 00:00:00-03'   -- resultado em 01/02/2027 (migração 032)
   where linha = 'Marvel Legends' and ano = 2026
  returning id, nome, abre_em, encerra_em, resultado_em
), d as (
  -- As escolhas (ballot_items, ballot_escolhas) saem junto, por cascade.
  delete from public.ballots where poll_id in (select id from p) returning 1
)
select nome,
       abre_em    at time zone 'America/Sao_Paulo' as abre_brt,
       encerra_em at time zone 'America/Sao_Paulo' as encerra_brt,
       resultado_em at time zone 'America/Sao_Paulo' as resultado_brt,
       (select count(*) from d) as votos_apagados
  from p;

-- 32: data do resultado guardada no banco (Rodrigo, 21/12/2026): o site não mostra mais data fixa.
-- Vazia = o site não mostra a data do resultado. Não pode ser antes do encerramento.
-- Leitura: a política polls_leitura (migração 002) já libera a linha toda para anon e authenticated.
alter table public.polls
  add column if not exists resultado_em timestamptz,
  add constraint polls_resultado_depois_encerra check (resultado_em is null or resultado_em >= encerra_em);

-- Votação 2026: resultado em 01/02/2027 00:00 de Brasília, logo depois do fim do dia 31/01.
update public.polls
   set resultado_em = timestamptz '2027-02-01 00:00:00 America/Sao_Paulo'
 where linha = 'Marvel Legends' and ano = 2026;

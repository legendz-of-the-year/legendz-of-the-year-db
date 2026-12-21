-- 34: aviso de abertura verificado de hora em hora (Rodrigo, 21/12/2026), em vez de a cada 5 min (033).
-- Só age depois de polls.abre_em (data do banco). Mesmo nome = substitui o agendamento da 033.
select cron.schedule('aviso-abertura', '0 * * * *', 'select public.aviso_disparar()');

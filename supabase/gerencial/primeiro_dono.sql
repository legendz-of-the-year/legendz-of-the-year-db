-- MANUAL, uma vez por ambiente (não é migração). Inclui o primeiro dono do módulo gerencial.
-- 1. A pessoa precisa já ter entrado no site desse ambiente pelo menos uma vez.
-- 2. No SQL Editor do Supabase, troque <EMAIL_DO_DONO> pelo e-mail e rode.
--    NÃO salve o e-mail neste arquivo: o repositório é público.
-- Deve voltar 1 linha (dono). Nenhuma linha = o e-mail não está registrado ou ainda não foi confirmado.
insert into public.admins (user_id, papel)
select id, 'dono' from auth.users
 where lower(email) = lower('<EMAIL_DO_DONO>') and email_confirmed_at is not null
on conflict (user_id) do update set papel = 'dono'
returning papel, criado_em;

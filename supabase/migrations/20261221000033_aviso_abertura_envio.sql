-- 33: envio do e-mail "a votação abriu" (Rodrigo, 21/12/2026). Quem marcou perfis.avisar_abertura (028)
-- recebe um e-mail quando a votação abre. Nada de data fixa: vale polls.abre_em/encerra_em do banco.
--
-- Fluxo: o pg_cron roda aviso_disparar() a cada 5 min. Se houver votação aberta e alguém esperando o aviso,
-- ele chama a Edge Function aviso-abertura (pg_net), que reserva as pessoas (aviso_reservar marca avisado_em
-- antes de enviar: ninguém recebe duas vezes), manda pelo Resend e desfaz a reserva se o envio falhar.
--
-- Sem configuração não faz nada: o endereço da função e o segredo ficam no Vault de cada ambiente
-- (aviso_url, aviso_segredo), criados à mão, nunca em migração.

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

-- Reserva até p_limite pessoas e devolve o e-mail (só para a Edge Function, com a chave de serviço).
create or replace function public.aviso_reservar(p_limite int default 100)
returns table (user_id uuid, email text, apelido text)
language sql volatile security definer set search_path = public as $$
  with alvo as (
    select pf.user_id
      from public.perfis pf
      join auth.users u on u.id = pf.user_id
     where pf.avisar_abertura
       and pf.avisado_em is null
       and u.email is not null
       and exists (select 1 from public.polls p where p.abre_em <= now() and p.encerra_em > now())
     order by pf.user_id
     limit greatest(1, least(coalesce(p_limite, 100), 100))
       for update of pf skip locked
  )
  update public.perfis pf
     set avisado_em = now()
    from alvo, auth.users u
   where pf.user_id = alvo.user_id and u.id = pf.user_id
  returning pf.user_id, u.email::text, pf.apelido;
$$;

-- Envio falhou: libera de novo para a próxima rodada.
create or replace function public.aviso_desfazer(p_ids uuid[])
returns void language sql volatile security definer set search_path = public as $$
  update public.perfis set avisado_em = null where user_id = any (p_ids);
$$;

-- Chamado pelo pg_cron: só aciona a função quando há votação aberta e alguém esperando.
create or replace function public.aviso_disparar()
returns void language plpgsql volatile security definer set search_path = public as $$
declare
  v_url text;
  v_segredo text;
begin
  if not exists (select 1 from public.polls p where p.abre_em <= now() and p.encerra_em > now()) then return; end if;
  if not exists (select 1 from public.perfis pf join auth.users u on u.id = pf.user_id
                  where pf.avisar_abertura and pf.avisado_em is null and u.email is not null) then return; end if;
  select decrypted_secret into v_url     from vault.decrypted_secrets where name = 'aviso_url';
  select decrypted_secret into v_segredo from vault.decrypted_secrets where name = 'aviso_segredo';
  if v_url is null or v_segredo is null then return; end if;
  perform net.http_post(
    url     := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-aviso-segredo', v_segredo),
    body    := '{}'::jsonb,
    timeout_milliseconds := 30000);
end $$;

revoke all on function public.aviso_reservar(int)    from public, anon, authenticated;
revoke all on function public.aviso_desfazer(uuid[]) from public, anon, authenticated;
revoke all on function public.aviso_disparar()       from public, anon, authenticated;
grant execute on function public.aviso_reservar(int)    to service_role;
grant execute on function public.aviso_desfazer(uuid[]) to service_role;

-- a cada 5 minutos (mesmo nome = atualiza o agendamento, não duplica)
select cron.schedule('aviso-abertura', '*/5 * * * *', 'select public.aviso_disparar()');

-- 38: o lembrete vai só a quem aceitou o texto que fala dele (23/12/2026).
-- Quem marcou o aviso antes aceitou apenas o aviso único da abertura: fica sem aceite (null) até marcar de novo.
-- O aviso de abertura (avisar_abertura, 028/033/034) continua igual.
alter table public.perfis add column if not exists lembrete_aceito_em timestamptz;

-- O site manda a coluna só quando a pessoa marca a opção no perfil; a hora é sempre a do banco.
-- Desmarcar o aviso apaga o aceite. Mudar apelido ou foto não mexe nele.
create or replace function privado.lembrete_aceite()
returns trigger language plpgsql set search_path = '' as $$
begin
  if not new.avisar_abertura then
    new.lembrete_aceito_em := null;
  elsif new.lembrete_aceito_em is not null
        and (tg_op = 'INSERT' or new.lembrete_aceito_em is distinct from old.lembrete_aceito_em) then
    new.lembrete_aceito_em := now();
  end if;
  return new;
end $$;
revoke all on function privado.lembrete_aceite() from public, anon, authenticated;

drop trigger if exists perfis_lembrete_aceite on public.perfis;
create trigger perfis_lembrete_aceite before insert or update on public.perfis
for each row execute function privado.lembrete_aceite();

-- Prévia e envio leem esta view (037); única mudança: exige o aceite.
create or replace view privado.lembrete_pendente as
select p.id as poll_id, pf.user_id, u.email::text as email
  from public.polls p
  cross join public.perfis pf
  join auth.users u on u.id = pf.user_id
 where p.abre_em <= now() and p.encerra_em > now()
   and pf.avisar_abertura and pf.lembrete_aceito_em is not null
   and u.email is not null and u.email_confirmed_at is not null
   and not exists (select 1 from public.ballots b where b.poll_id = p.id and b.user_id = pf.user_id)
   and not exists (select 1 from public.votos_anulados a where a.poll_id = p.id and a.user_id = pf.user_id)
   and not exists (select 1 from public.lembretes l where l.poll_id = p.id and l.user_id = pf.user_id);
revoke all on privado.lembrete_pendente from public, anon, authenticated;

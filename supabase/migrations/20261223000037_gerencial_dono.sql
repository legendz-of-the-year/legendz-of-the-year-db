-- 37: módulo gerencial, etapa 3 (Rodrigo, 23/12/2026), tudo só para o dono:
-- números, suspeitos, anular/restaurar voto, moderação, datas da votação, lembrete e auditoria.

-- ---------------------------------------------------------------------------
-- Números
-- ---------------------------------------------------------------------------
create or replace function public.admin_numeros(p_poll_id bigint)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform privado.exigir('dono');
  return jsonb_build_object(
    'registrados',     (select count(*) from auth.users where email_confirmed_at is not null),
    'nao_confirmados', (select count(*) from auth.users where email_confirmed_at is null),
    'votantes',        (select count(*) from public.ballots where poll_id = p_poll_id),
    'anulados',        (select count(*) from public.votos_anulados a
                          join public.ballots b on b.poll_id = a.poll_id and b.user_id = a.user_id
                         where a.poll_id = p_poll_id),
    'avisos',          (select count(*) from public.perfis where avisar_abertura),
    -- dias sem nada não aparecem aqui; a tela completa com zero
    'cadastros_dia', coalesce((select jsonb_agg(jsonb_build_object('dia', d.dia, 'n', d.n) order by d.dia)
        from (select (created_at at time zone 'America/Sao_Paulo')::date as dia, count(*) as n
                from auth.users where email_confirmed_at is not null group by 1) d), '[]'::jsonb),
    'votos_dia', coalesce((select jsonb_agg(jsonb_build_object('dia', d.dia, 'n', d.n) order by d.dia)
        from (select (criado_em at time zone 'America/Sao_Paulo')::date as dia, count(*) as n
                from public.ballots where poll_id = p_poll_id group by 1) d), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- Suspeitos: INDÍCIOS, nada é automático. Devolve só contas e o motivo, nunca o conteúdo do voto.
--   rajada:   5+ contas criadas em sequência, com no máximo 60 s entre uma e a próxima
--   identico: 2+ contas com o voto exatamente igual, só votos com 6+ escolhas (poucas escolhas coincidem à toa)
-- Votos de quem tem acesso ao módulo ficam fora da comparação: senão bastaria o admin votar para
-- descobrir o voto de outra pessoa.
-- ---------------------------------------------------------------------------
create or replace function public.admin_suspeitos(p_poll_id bigint)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform privado.exigir('dono');
  return (
    with ordem as (
      select u.id, u.created_at,
             case when u.created_at - lag(u.created_at) over (order by u.created_at, u.id) <= interval '60 seconds'
                  then 0 else 1 end as novo
        from auth.users u
    ), ilhas as (
      select id, created_at, sum(novo) over (order by created_at, id) as ilha from ordem
    ), assinaturas as (
      select b.user_id,
             md5(string_agg(e.categoria_id || ':' || e.posicao || ':' || coalesce('f' || e.figure_id, 'c' || e.colecao_id),
                            ',' order by e.categoria_id, e.posicao)) as assinatura
        from public.ballots b
        join public.ballot_escolhas e on e.ballot_id = b.id
       where b.poll_id = p_poll_id
         and not exists (select 1 from public.admins a where a.user_id = b.user_id)
       group by b.user_id
      having count(*) >= 6
    ), membros as (
      select 'rajada' as tipo, 'r' || ilha as grupo, id as user_id from ilhas
       where ilha in (select ilha from ilhas group by ilha having count(*) >= 5)
      union all
      select 'identico', 'i' || assinatura, user_id from assinaturas
       where assinatura in (select assinatura from assinaturas group by assinatura having count(*) >= 2)
    ), grupos as (
      select m.tipo, m.grupo, count(*) as n, min(u.created_at) as de, max(u.created_at) as ate,
             jsonb_agg(jsonb_build_object(
               'user_id', u.id, 'email', u.email, 'apelido', pf.apelido, 'created_at', u.created_at,
               'votou', b.id is not null, 'anulado', an.user_id is not null) order by u.created_at, u.id) as contas
        from membros m
        join auth.users u on u.id = m.user_id
        left join public.perfis pf on pf.user_id = u.id
        left join public.ballots b on b.user_id = u.id and b.poll_id = p_poll_id
        left join public.votos_anulados an on an.user_id = u.id and an.poll_id = p_poll_id
       group by m.tipo, m.grupo
    )
    select coalesce(jsonb_agg(jsonb_build_object('tipo', tipo, 'total', n, 'de', de, 'ate', ate, 'contas', contas)
                              order by n desc, de), '[]'::jsonb)
      from grupos);
end $$;

-- ---------------------------------------------------------------------------
-- Anular / restaurar voto (reversível; o voto continua guardado, só não conta)
-- ---------------------------------------------------------------------------
create or replace function public.admin_anular_voto(p_poll_id bigint, p_user_id uuid, p_motivo text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_motivo text := btrim(coalesce(p_motivo, ''));
begin
  perform privado.exigir('dono');
  if char_length(v_motivo) not between 3 and 300 then
    raise exception 'Escreva o motivo (3 a 300 caracteres).' using errcode = '22023';
  end if;
  if not exists (select 1 from public.ballots where poll_id = p_poll_id and user_id = p_user_id) then
    raise exception 'Esta pessoa não tem voto salvo.' using errcode = 'P0001';
  end if;
  insert into public.votos_anulados (poll_id, user_id, motivo, criado_por)
  values (p_poll_id, p_user_id, v_motivo, auth.uid()) on conflict (poll_id, user_id) do nothing;
  if not found then raise exception 'Este voto já está anulado.' using errcode = 'P0001'; end if;
  perform privado.auditar('voto_anulado', p_user_id, null, jsonb_build_object('poll_id', p_poll_id, 'motivo', v_motivo));
end $$;

create or replace function public.admin_restaurar_voto(p_poll_id bigint, p_user_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_motivo text;
begin
  perform privado.exigir('dono');
  delete from public.votos_anulados where poll_id = p_poll_id and user_id = p_user_id returning motivo into v_motivo;
  if not found then raise exception 'Este voto não está anulado.' using errcode = 'P0001'; end if;
  perform privado.auditar('voto_restaurado', p_user_id, jsonb_build_object('poll_id', p_poll_id, 'motivo', v_motivo), null);
end $$;

-- ---------------------------------------------------------------------------
-- Moderação
-- ---------------------------------------------------------------------------
create or replace function public.admin_trocar_apelido(p_user_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_antes text;
begin
  perform privado.exigir('dono');
  select apelido into v_antes from public.perfis where user_id = p_user_id for update;
  if not found then raise exception 'Esta pessoa não tem perfil.' using errcode = 'P0001'; end if;
  if v_antes = 'Participante' then return; end if;
  update public.perfis set apelido = 'Participante' where user_id = p_user_id;
  perform privado.auditar('apelido_trocado', p_user_id,
    jsonb_build_object('apelido', v_antes), jsonb_build_object('apelido', 'Participante'));
end $$;

-- Tira a foto do perfil e devolve os arquivos da pasta da pessoa. Quem apaga os arquivos é a tela, pela
-- API do Storage (a policy abaixo): apagar storage.objects por SQL deixaria o arquivo órfão.
create or replace function public.admin_remover_foto(p_user_id uuid)
returns text[] language plpgsql volatile security definer set search_path = '' as $$
declare
  v_antes text;
  v_arquivos text[];
begin
  perform privado.exigir('dono');
  select avatar_path into v_antes from public.perfis where user_id = p_user_id for update;
  if not found then raise exception 'Esta pessoa não tem perfil.' using errcode = 'P0001'; end if;
  select coalesce(array_agg(o.name), '{}') into v_arquivos
    from storage.objects o
   where o.bucket_id = 'avatares' and o.name like p_user_id::text || '/%';
  if v_antes is not null then
    update public.perfis set avatar_path = null where user_id = p_user_id;
  end if;
  if v_antes is not null or cardinality(v_arquivos) > 0 then
    perform privado.auditar('foto_removida', p_user_id, jsonb_build_object('tinha_foto', v_antes is not null), null);
  end if;
  return v_arquivos;
end $$;

-- O Storage exige ver + apagar para remover um arquivo. Só o dono, só no bucket de avatares.
create policy avatares_dono_ver on storage.objects
  for select to authenticated using (bucket_id = 'avatares' and (select public.admin_papel()) = 'dono');
create policy avatares_dono_apagar on storage.objects
  for delete to authenticated using (bucket_id = 'avatares' and (select public.admin_papel()) = 'dono');

-- ---------------------------------------------------------------------------
-- Datas da votação. A tela manda data e hora de Brasília, sem fuso; a conversão é aqui.
-- Encerrar libera a classificação pública (a view usa encerra_em); reabrir volta a esconder.
-- ---------------------------------------------------------------------------
create or replace function privado.gravar_datas(
  p_acao text, p_poll_id bigint, p_abre timestamptz, p_encerra timestamptz, p_resultado timestamptz)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v public.polls%rowtype;
begin
  select * into v from public.polls where id = p_poll_id for update;
  if not found then raise exception 'Votação não encontrada.' using errcode = 'P0001'; end if;
  if p_abre is null or p_encerra is null then
    raise exception 'Informe a abertura e o encerramento.' using errcode = '22023';
  end if;
  if p_encerra <= p_abre then
    raise exception 'O encerramento precisa ser depois da abertura.' using errcode = '22023';
  end if;
  if p_resultado is not null and p_resultado < p_encerra then
    raise exception 'O resultado não pode sair antes do encerramento.' using errcode = '22023';
  end if;
  update public.polls set abre_em = p_abre, encerra_em = p_encerra, resultado_em = p_resultado where id = p_poll_id;
  perform privado.auditar(p_acao, null,
    jsonb_build_object('poll_id', p_poll_id, 'abre_em', v.abre_em, 'encerra_em', v.encerra_em, 'resultado_em', v.resultado_em),
    jsonb_build_object('poll_id', p_poll_id, 'abre_em', p_abre, 'encerra_em', p_encerra, 'resultado_em', p_resultado));
end $$;

create or replace function public.admin_definir_datas(
  p_poll_id bigint, p_abre timestamp, p_encerra timestamp, p_resultado timestamp default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform privado.exigir('dono');
  perform privado.gravar_datas('datas_alteradas', p_poll_id, p_abre at time zone 'America/Sao_Paulo',
    p_encerra at time zone 'America/Sao_Paulo', p_resultado at time zone 'America/Sao_Paulo');
end $$;

create or replace function public.admin_encerrar_agora(p_poll_id bigint)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v public.polls%rowtype;
begin
  perform privado.exigir('dono');
  select * into v from public.polls where id = p_poll_id for update;
  if not found or now() < v.abre_em or now() >= v.encerra_em then
    raise exception 'A votação não está aberta.' using errcode = 'P0001';
  end if;
  perform privado.gravar_datas('votacao_encerrada', p_poll_id, v.abre_em, now(), v.resultado_em);
end $$;

create or replace function public.admin_reabrir(p_poll_id bigint, p_encerra timestamp, p_resultado timestamp default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v public.polls%rowtype;
  v_encerra timestamptz := p_encerra at time zone 'America/Sao_Paulo';
begin
  perform privado.exigir('dono');
  select * into v from public.polls where id = p_poll_id for update;
  if not found or now() < v.encerra_em then
    raise exception 'A votação não está encerrada.' using errcode = 'P0001';
  end if;
  if v_encerra is null or v_encerra <= now() then
    raise exception 'O novo encerramento precisa ser no futuro.' using errcode = '22023';
  end if;
  perform privado.gravar_datas('votacao_reaberta', p_poll_id, v.abre_em, v_encerra, p_resultado at time zone 'America/Sao_Paulo');
end $$;

-- ---------------------------------------------------------------------------
-- Lembrete a quem não votou. Só quem marcou o aviso por e-mail, só com a votação aberta,
-- no máximo um por pessoa por votação (chave primária). Quem envia é a Edge Function lembrete-voto.
-- ---------------------------------------------------------------------------
create table public.lembretes (
  poll_id     bigint      not null references public.polls (id) on delete cascade,
  user_id     uuid        not null references auth.users (id) on delete cascade,
  enviado_em  timestamptz not null default now(),
  primary key (poll_id, user_id)
);
alter table public.lembretes enable row level security;
revoke all on public.lembretes from public, anon, authenticated;

create or replace view privado.lembrete_pendente as
select p.id as poll_id, pf.user_id, u.email::text as email
  from public.polls p
  cross join public.perfis pf
  join auth.users u on u.id = pf.user_id
 where p.abre_em <= now() and p.encerra_em > now()
   and pf.avisar_abertura
   and u.email is not null and u.email_confirmed_at is not null
   and not exists (select 1 from public.ballots b where b.poll_id = p.id and b.user_id = pf.user_id)
   and not exists (select 1 from public.votos_anulados a where a.poll_id = p.id and a.user_id = pf.user_id)
   and not exists (select 1 from public.lembretes l where l.poll_id = p.id and l.user_id = pf.user_id);
revoke all on privado.lembrete_pendente from public, anon, authenticated;

create or replace function public.admin_lembrete_previa(p_poll_id bigint)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform privado.exigir('dono');
  return jsonb_build_object(
    'aberta',      exists (select 1 from public.polls where id = p_poll_id and abre_em <= now() and encerra_em > now()),
    'pendentes',   (select count(*) from privado.lembrete_pendente where poll_id = p_poll_id),
    'ja_enviados', (select count(*) from public.lembretes where poll_id = p_poll_id));
end $$;

-- Chamada pela Edge Function com o token de quem clicou: confere o dono e deixa o registro.
create or replace function public.admin_lembrete_iniciar(p_poll_id bigint)
returns int language plpgsql volatile security definer set search_path = '' as $$
declare
  v_n int;
begin
  perform privado.exigir('dono');
  if not exists (select 1 from public.polls where id = p_poll_id and abre_em <= now() and encerra_em > now()) then
    raise exception 'A votação não está aberta.' using errcode = 'P0001';
  end if;
  select count(*) into v_n from privado.lembrete_pendente where poll_id = p_poll_id;
  if v_n > 0 then
    perform privado.auditar('lembrete_enviado', null, null, jsonb_build_object('poll_id', p_poll_id, 'pessoas', v_n));
  end if;
  return v_n;
end $$;

-- Só a Edge Function (service_role): reserva antes de enviar, para ninguém receber duas vezes.
create or replace function public.lembrete_reservar(p_poll_id bigint, p_limite int default 49)
returns table (user_id uuid, email text)
language sql volatile security definer set search_path = '' as $$
  with alvo as (
    select k.user_id, k.email from privado.lembrete_pendente k
     where k.poll_id = p_poll_id order by k.user_id limit greatest(1, least(coalesce(p_limite, 49), 49))
  ), novo as (
    insert into public.lembretes (poll_id, user_id) select p_poll_id, a.user_id from alvo a
    on conflict do nothing returning lembretes.user_id
  )
  select a.user_id, a.email from alvo a join novo n on n.user_id = a.user_id order by a.user_id;
$$;

create or replace function public.lembrete_desfazer(p_poll_id bigint, p_ids uuid[])
returns void language sql volatile security definer set search_path = '' as $$
  delete from public.lembretes where poll_id = p_poll_id and user_id = any (p_ids);
$$;

-- ---------------------------------------------------------------------------
-- Auditoria
-- ---------------------------------------------------------------------------
create or replace function public.admin_auditoria(p_limite int default 50, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform privado.exigir('dono');
  return jsonb_build_object(
    'total', (select count(*) from public.auditoria),
    'itens', coalesce((
      select jsonb_agg(jsonb_build_object('quando', a.quando, 'acao', a.acao, 'quem', q.email, 'alvo', v.email,
                                          'antes', a.antes, 'depois', a.depois) order by a.id desc)
        from (select * from public.auditoria order by id desc
               limit greatest(1, least(coalesce(p_limite, 50), 200)) offset greatest(0, coalesce(p_offset, 0))) a
        left join auth.users q on q.id = a.quem
        left join auth.users v on v.id = a.alvo), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- Permissões
-- ---------------------------------------------------------------------------
revoke all on all functions in schema privado from public, anon, authenticated;
revoke all on function
  public.admin_numeros(bigint), public.admin_suspeitos(bigint),
  public.admin_anular_voto(bigint, uuid, text), public.admin_restaurar_voto(bigint, uuid),
  public.admin_trocar_apelido(uuid), public.admin_remover_foto(uuid),
  public.admin_definir_datas(bigint, timestamp, timestamp, timestamp),
  public.admin_encerrar_agora(bigint), public.admin_reabrir(bigint, timestamp, timestamp),
  public.admin_lembrete_previa(bigint), public.admin_lembrete_iniciar(bigint), public.admin_auditoria(int, int)
  from public, anon;
grant execute on function
  public.admin_numeros(bigint), public.admin_suspeitos(bigint),
  public.admin_anular_voto(bigint, uuid, text), public.admin_restaurar_voto(bigint, uuid),
  public.admin_trocar_apelido(uuid), public.admin_remover_foto(uuid),
  public.admin_definir_datas(bigint, timestamp, timestamp, timestamp),
  public.admin_encerrar_agora(bigint), public.admin_reabrir(bigint, timestamp, timestamp),
  public.admin_lembrete_previa(bigint), public.admin_lembrete_iniciar(bigint), public.admin_auditoria(int, int)
  to authenticated;
revoke all on function public.lembrete_reservar(bigint, int), public.lembrete_desfazer(bigint, uuid[]) from public, anon, authenticated;
grant execute on function public.lembrete_reservar(bigint, int), public.lembrete_desfazer(bigint, uuid[]) to service_role;

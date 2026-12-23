-- 36: módulo gerencial, etapa 2 (Rodrigo, 23/12/2026): localização aproximada, SÓ país e estado.
-- Vem da Cloudflare (o Worker do site lê request.cf). Não guarda cidade nem IP. Some junto com a conta.
-- É só informativo: como vem pelo navegador da pessoa, não serve de prova de nada.

create table public.locais (
  user_id        uuid        primary key references auth.users (id) on delete cascade,
  pais           text        not null check (pais ~ '^[A-Z]{2}$'),          -- ISO 3166-1, ex.: BR
  uf             text        check (uf ~ '^[A-Z0-9]{1,3}$'),                 -- ISO 3166-2 sem o país, ex.: SP
  estado         text        check (char_length(estado) between 1 and 80),   -- ex.: São Paulo
  atualizado_em  timestamptz not null default now()
);
alter table public.locais enable row level security;     -- sem policy: só as funções acessam
revoke all on public.locais from public, anon, authenticated;

-- Grava SÓ o registro de quem está logado. Valor fora do formato é ignorado, sem erro.
create or replace function public.registrar_local(p_pais text, p_uf text default null, p_estado text default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid    uuid := auth.uid();
  v_uf     text := case when p_uf ~ '^[A-Z0-9]{1,3}$' then p_uf end;
  v_estado text := btrim(p_estado);
begin
  if v_uid is null then raise exception 'Faça login.' using errcode = '28000'; end if;
  if p_pais is null or p_pais !~ '^[A-Z]{2}$' or p_pais = 'XX' then return; end if;   -- XX = Cloudflare não sabe
  if v_estado is null or char_length(v_estado) not between 1 and 80 or v_estado ~ '[[:cntrl:]<>]' then
    v_estado := null;
  end if;
  insert into public.locais as l (user_id, pais, uf, estado) values (v_uid, p_pais, v_uf, v_estado)
  on conflict (user_id) do update
     set pais = excluded.pais, uf = excluded.uf, estado = excluded.estado, atualizado_em = now()
   where l.atualizado_em < now() - interval '12 hours';   -- no máximo ~1 gravação por dia
end $$;
revoke all on function public.registrar_local(text, text, text) from public, anon;
grant execute on function public.registrar_local(text, text, text) to authenticated;

-- Registrados: igual à 035, mais país e estado.
create or replace function public.admin_registrados(
  p_poll_id bigint, p_busca text default '', p_filtro text default 'todos', p_limite int default 50, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_busca text := lower(btrim(coalesce(p_busca, '')));
begin
  perform privado.exigir('dono');
  if p_filtro is null or p_filtro not in ('todos', 'votou', 'nao_votou', 'anulado') then
    raise exception 'Filtro inválido.' using errcode = '22023';
  end if;
  return (
    with base as (
      select u.id, u.email::text as email, pf.apelido, pf.avatar_path, u.created_at,
             u.email_confirmed_at is not null as confirmado,
             greatest(u.last_sign_in_at, (select max(s.updated_at) from auth.sessions s where s.user_id = u.id)) as ultimo_acesso,
             (select array_agg(i.provider order by i.provider) from auth.identities i where i.user_id = u.id) as logins,
             b.id is not null as votou, b.criado_em as votou_em, b.atualizado_em as voto_atualizado_em,
             an.user_id is not null as anulado, an.motivo as anulado_motivo,
             coalesce(pf.avisar_abertura, false) as aviso,
             l.pais, l.uf, l.estado
        from auth.users u
        left join public.perfis  pf on pf.user_id = u.id
        left join public.locais  l  on l.user_id = u.id
        left join public.ballots b  on b.user_id = u.id and b.poll_id = p_poll_id
        left join public.votos_anulados an on an.user_id = u.id and an.poll_id = p_poll_id
       where (v_busca = '' or strpos(lower(coalesce(u.email, '')), v_busca) > 0
                           or strpos(lower(coalesce(pf.apelido, '')), v_busca) > 0)
         and case p_filtro when 'votou' then b.id is not null
                           when 'nao_votou' then b.id is null
                           when 'anulado' then an.user_id is not null
                           else true end
    ), pagina as (
      select * from base order by created_at desc, id
       limit greatest(1, least(coalesce(p_limite, 50), 500)) offset greatest(0, coalesce(p_offset, 0))
    )
    select jsonb_build_object(
      'total', (select count(*) from base),
      'itens', coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at desc, p.id) from pagina p), '[]'::jsonb)));
end $$;

-- 35: módulo gerencial, etapa 1 (Rodrigo, 23/12/2026): quem acessa, lista de registrados e prévia da classificação.
--
-- Segurança: a tela não protege nada; quem protege são estas funções. Toda função admin_* confere o papel
-- de auth.uid() DENTRO dela (privado.exigir). As tabelas não têm policy nem grant para anon/authenticated.
-- Papéis: 'dono' vê tudo; 'classificacao' vê só a prévia da classificação.
-- Ninguém, nem o dono, vê em quem uma pessoa votou: nenhuma função devolve as escolhas de alguém.
-- O primeiro dono é incluído à mão (supabase/gerencial/primeiro_dono.sql), nunca por migração.

-- Esquema fora da API (o PostgREST só expõe o public)
create schema if not exists privado;
revoke all on schema privado from public, anon, authenticated;

create table public.admins (
  user_id     uuid        primary key references auth.users (id) on delete cascade,
  papel       text        not null check (papel in ('dono', 'classificacao')),
  criado_em   timestamptz not null default now(),
  criado_por  uuid        references auth.users (id) on delete set null
);
alter table public.admins enable row level security;      -- sem policy: só as funções acessam
revoke all on public.admins from public, anon, authenticated;

-- Registro do que os donos fizeram. "alvo" some junto com a conta da pessoa (LGPD).
create table public.auditoria (
  id       bigint      generated always as identity primary key,
  quando   timestamptz not null default now(),
  quem     uuid        references auth.users (id) on delete set null,
  acao     text        not null,
  alvo     uuid        references auth.users (id) on delete cascade,
  antes    jsonb,
  depois   jsonb
);
create index auditoria_quando_idx on public.auditoria (quando desc);
alter table public.auditoria enable row level security;
revoke all on public.auditoria from public, anon, authenticated;

-- Voto anulado: por pessoa e votação, e não na cédula, porque apagar o voto e votar de novo cria outra cédula.
-- (as telas de anular/restaurar vêm na etapa 3; a classificação já respeita a tabela)
create table public.votos_anulados (
  poll_id     bigint      not null references public.polls (id) on delete cascade,
  user_id     uuid        not null references auth.users (id) on delete cascade,
  motivo      text        not null check (char_length(motivo) between 3 and 300),
  criado_em   timestamptz not null default now(),
  criado_por  uuid        references auth.users (id) on delete set null,
  primary key (poll_id, user_id)
);
alter table public.votos_anulados enable row level security;
revoke all on public.votos_anulados from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Papel de quem está logado (null = sem acesso). A tela usa para decidir o que mostrar.
-- ---------------------------------------------------------------------------
create or replace function public.admin_papel()
returns text language sql stable security definer set search_path = '' as $$
  select a.papel from public.admins a where a.user_id = auth.uid();
$$;

create or replace function privado.exigir(variadic p_papeis text[])
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.admins a where a.user_id = auth.uid() and a.papel = any (p_papeis)
  ) then
    raise exception 'Página não encontrada.' using errcode = '42501';
  end if;
end $$;

create or replace function privado.auditar(p_acao text, p_alvo uuid, p_antes jsonb, p_depois jsonb)
returns void language sql volatile security definer set search_path = '' as $$
  insert into public.auditoria (quem, acao, alvo, antes, depois)
  values (auth.uid(), p_acao, p_alvo, p_antes, p_depois);
$$;

-- ---------------------------------------------------------------------------
-- Classificação: UMA regra só (pontos e desempate da migração 026), sem filtro de data.
-- A view pública continua bloqueada até polls.encerra_em; a prévia lê a mesma base.
-- ---------------------------------------------------------------------------
create or replace view privado.classificacao as
select
  p.id                                             as poll_id,
  c.codigo                                         as categoria,
  c.nome                                           as categoria_nome,
  c.ordem                                          as categoria_ordem,
  coalesce(e.figure_id, e.colecao_id)              as item_id,
  coalesce(f.nome, co.nome)                        as nome,
  coalesce(f.caminho_imagem, co.caminho_imagem)    as caminho_imagem,
  sum(e.pontos)::int                               as pontos,
  count(*)::int                                    as mencoes,
  count(*) filter (where e.posicao = 1)::int       as primeiros_lugares,
  count(*) filter (where e.posicao = 2)::int       as segundos_lugares,
  rank() over (
    partition by p.id, c.id
    order by sum(e.pontos) desc,
             count(*) filter (where e.posicao = 1) desc,
             count(*) desc,
             count(*) filter (where e.posicao = 2) desc
  )                                                as colocacao
from public.ballot_escolhas e
join public.ballots         b  on b.id = e.ballot_id
join public.polls           p  on p.id = b.poll_id
join public.poll_categorias c  on c.id = e.categoria_id
left join public.figures    f  on f.id = e.figure_id
left join public.colecoes   co on co.id = e.colecao_id
where not exists (select 1 from public.votos_anulados a where a.poll_id = b.poll_id and a.user_id = b.user_id)
group by p.id, c.id, c.codigo, c.nome, c.ordem,
         coalesce(e.figure_id, e.colecao_id),
         coalesce(f.nome, co.nome), coalesce(f.caminho_imagem, co.caminho_imagem);
revoke all on privado.classificacao from public, anon, authenticated;

-- Mesmas colunas e mesmo bloqueio de antes (026): só votação encerrada.
create or replace view public.resultado_categorias
with (security_invoker = false) as
select k.poll_id, k.categoria, k.categoria_nome, k.categoria_ordem, k.item_id, k.nome, k.caminho_imagem,
       k.pontos, k.mencoes, k.primeiros_lugares, k.segundos_lugares, k.colocacao
  from privado.classificacao k
  join public.polls p on p.id = k.poll_id
 where now() >= p.encerra_em;
revoke all on public.resultado_categorias from public, anon, authenticated;
grant select on public.resultado_categorias to anon, authenticated;

-- View antiga (003, ballot_items): também passa a ignorar voto anulado.
create or replace view public.resultado_geral
with (security_invoker = false) as
select
  p.id                                   as poll_id,
  f.id                                   as figure_id,
  f.nome,
  f.onda,
  f.pack,
  f.caminho_imagem,
  sum(bi.pontos)::int                    as pontos,
  count(*)::int                          as votos,
  count(*) filter (where bi.posicao = 1)::int as primeiros_lugares,
  rank() over (
    partition by p.id
    order by sum(bi.pontos) desc,
             count(*) filter (where bi.posicao = 1) desc
  )                                      as colocacao
from public.ballot_items bi
join public.ballots b on b.id = bi.ballot_id
join public.polls   p on p.id = b.poll_id
join public.figures f on f.id = bi.figure_id
where now() >= p.encerra_em
  and not exists (select 1 from public.votos_anulados a where a.poll_id = b.poll_id and a.user_id = b.user_id)
group by p.id, f.id;
revoke all on public.resultado_geral from public, anon, authenticated;
grant select on public.resultado_geral to anon, authenticated;

-- Prévia: dono e 'classificacao'. Só totais por item.
create or replace function public.admin_classificacao(p_poll_id bigint)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform privado.exigir('dono', 'classificacao');
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'codigo', c.codigo, 'nome', c.nome,
             'itens', coalesce((
               select jsonb_agg(jsonb_build_object(
                        'colocacao', k.colocacao, 'nome', k.nome, 'caminho_imagem', k.caminho_imagem,
                        'pontos', k.pontos, 'mencoes', k.mencoes,
                        'primeiros', k.primeiros_lugares, 'segundos', k.segundos_lugares)
                      order by k.colocacao, k.nome)
                 from privado.classificacao k
                where k.poll_id = c.poll_id and k.categoria = c.codigo), '[]'::jsonb))
           order by c.ordem), '[]'::jsonb)
      from public.poll_categorias c
     where c.poll_id = p_poll_id);
end $$;

-- ---------------------------------------------------------------------------
-- Registrados (só dono)
-- p_filtro: todos | votou | nao_votou | anulado. Ordem: cadastro mais novo primeiro.
-- ---------------------------------------------------------------------------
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
             coalesce(pf.avisar_abertura, false) as aviso
        from auth.users u
        left join public.perfis  pf on pf.user_id = u.id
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

-- ---------------------------------------------------------------------------
-- Acessos (só dono). Pela tela só existe o papel 'classificacao'; dono não se cria nem se remove aqui.
-- ---------------------------------------------------------------------------
create or replace function public.admin_acessos()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform privado.exigir('dono');
  return (select coalesce(jsonb_agg(jsonb_build_object(
            'user_id', a.user_id, 'email', u.email, 'apelido', pf.apelido, 'papel', a.papel, 'criado_em', a.criado_em)
            order by a.papel desc, a.criado_em), '[]'::jsonb)
            from public.admins a
            join auth.users u on u.id = a.user_id
            left join public.perfis pf on pf.user_id = a.user_id);
end $$;

create or replace function public.admin_liberar_acesso(p_email text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  perform privado.exigir('dono');
  select u.id into v_id from auth.users u
   where lower(u.email) = lower(btrim(p_email)) and u.email_confirmed_at is not null
   order by u.created_at limit 1;
  if v_id is null then
    raise exception 'Este e-mail não está registrado no site.' using errcode = 'P0001';
  end if;
  insert into public.admins (user_id, papel, criado_por) values (v_id, 'classificacao', auth.uid())
  on conflict (user_id) do nothing;
  if not found then
    raise exception 'Esta pessoa já tem acesso.' using errcode = 'P0001';
  end if;
  perform privado.auditar('acesso_liberado', v_id, null, jsonb_build_object('papel', 'classificacao'));
end $$;

create or replace function public.admin_remover_acesso(p_user_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform privado.exigir('dono');
  delete from public.admins where user_id = p_user_id and papel = 'classificacao';
  if not found then
    raise exception 'Este acesso não pode ser removido por aqui.' using errcode = 'P0001';
  end if;
  perform privado.auditar('acesso_removido', p_user_id, jsonb_build_object('papel', 'classificacao'), null);
end $$;

revoke all on all functions in schema privado from public, anon, authenticated;
revoke all on function
  public.admin_papel(), public.admin_classificacao(bigint), public.admin_registrados(bigint, text, text, int, int),
  public.admin_acessos(), public.admin_liberar_acesso(text), public.admin_remover_acesso(uuid)
  from public, anon;
grant execute on function
  public.admin_papel(), public.admin_classificacao(bigint), public.admin_registrados(bigint, text, text, int, int),
  public.admin_acessos(), public.admin_liberar_acesso(text), public.admin_remover_acesso(uuid)
  to authenticated;

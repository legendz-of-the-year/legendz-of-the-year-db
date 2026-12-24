-- O mínimo do Supabase que as migrações usam, para rodar num Postgres em memória (PGlite).
-- As permissões padrão são as do Supabase de verdade: tudo liberado para anon e authenticated,
-- para os testes provarem que as migrações fecham o que precisa ser fechado.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;

grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

-- login
create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
create table auth.users (
  id                  uuid primary key default gen_random_uuid(),
  email               varchar(255),
  email_confirmed_at  timestamptz default now(),
  last_sign_in_at     timestamptz,
  created_at          timestamptz not null default now()
);
create table auth.sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  updated_at timestamptz
);
create table auth.identities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null
);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

-- arquivos
create schema storage;
grant usage on schema storage to anon, authenticated, service_role;
create table storage.buckets (
  id text primary key, name text not null, public boolean default false,
  file_size_limit bigint, allowed_mime_types text[]
);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name text
);
alter table storage.objects enable row level security;
grant all on storage.objects to anon, authenticated, service_role;
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1 : array_length(string_to_array(name, '/'), 1) - 1];
$$;

-- pg_cron, pg_net e Vault: só guardam o que foi pedido
create schema extensions;
create schema cron;
create table cron.job (jobname text primary key, schedule text, command text);
create function cron.schedule(p_nome text, p_quando text, p_comando text) returns void language sql as $$
  insert into cron.job values (p_nome, p_quando, p_comando)
  on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command;
$$;
create schema net;
create table net.chamadas (id bigint generated always as identity, url text, headers jsonb, body jsonb);
create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int) returns bigint language sql as $$
  insert into net.chamadas (url, headers, body) values (url, headers, body) returning id;
$$;
create schema vault;
create table vault.decrypted_secrets (name text primary key, decrypted_secret text);

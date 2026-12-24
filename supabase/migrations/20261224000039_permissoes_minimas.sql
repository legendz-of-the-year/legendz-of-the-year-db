-- 39: visitantes e contas só com as permissões que usam (Rodrigo, 23/12/2026).
-- O padrão do Supabase dá escrita em tudo a anon e authenticated. O RLS já bloqueava; agora a permissão também não existe.
-- Leitura não muda. Quem grava: as funções do banco (security definer), a service_role e as migrações.
revoke insert, update, delete, truncate, references, trigger on all tables in schema public from public, anon, authenticated;

-- Única escrita direta do site: a pessoa cria e altera o próprio perfil (o RLS da 018 limita à linha dela).
grant insert, update on public.perfis to authenticated;

-- Tabelas novas criadas pelas migrações também nascem sem escrita: se precisar, dê o grant na própria migração.
alter default privileges in schema public revoke insert, update, delete, truncate, references, trigger on tables from anon, authenticated;

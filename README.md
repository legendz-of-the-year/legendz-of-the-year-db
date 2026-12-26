# legendz-best-figures-db

Esquema do banco da votação "Figura do Ano" (Supabase `bmmqokntsjwnlgijkveb`).

Rodar no SQL Editor, nesta ordem:

1. `supabase/migrations/20261205000001_tabelas.sql`
2. `supabase/migrations/20261205000002_rls.sql`
3. `supabase/migrations/20261205000003_resultado.sql`

Pontos: 1º = 10 ... 10º = 1. Resultado só aparece depois de `polls.encerra_em`.

## ⚠️ Antes do lançamento oficial (votação de teste aberta)

Desde 11/12/2026 a votação 2026 está aberta para TESTE (migração `20261211000025_votacao_aberta_teste.sql`,
abertura em 01/12/2026; fim continua no fim do dia 01/02/2027). Antes de divulgar, criar uma migração NOVA que:

1. volte a abertura oficial:
   `update public.polls set abre_em = '2027-01-01 00:00:00-03' where linha = 'Marvel Legends' and ano = 2026;`
2. apague os votos de teste (as escolhas saem junto, por cascade):
   `delete from public.ballots where poll_id = (select id from public.polls where linha = 'Marvel Legends' and ano = 2026);`

## Ambientes

| Ambiente | Projeto Supabase | Uso |
|---|---|---|
| DEV | `bmmqokntsjwnlgijkveb` | localhost, votação de teste aberta |
| PRODUÇÃO | `ibqdkheypgqbybdqchip` | marvellegends.com.br |

O `supabase/.temp/project-ref` aponta para o DEV. Na produção use sempre `--remote=<URI>` (não relinkar).

Aplicar migrações na produção (a URI leva a senha do banco: cole só no terminal, nunca em arquivo):

```
supabase db push --remote="<Session pooler URI da produção>"
supabase db query --remote="<mesma URI>" -f supabase/producao/lancamento.sql
```

`supabase/producao/lancamento.sql` é só da produção: abertura 01/01/2027 00:00 BRT, fim no fim do dia
01/02/2027 e zero votos. Rodar de novo antes de divulgar.

## Módulo gerencial (migrações 035 a 037)

Acesso pela tabela `admins`; toda função `admin_*` confere o papel de quem está logado. O primeiro dono entra à mão,
uma vez por ambiente: `supabase/gerencial/primeiro_dono.sql` (trocar o marcador só no SQL Editor; o repositório é público).

Lembrete a quem não votou: Edge Function `lembrete-voto`, deploy manual (não vai pela Action):

```
supabase functions deploy lembrete-voto --no-verify-jwt --use-api --project-ref <ref>
```

## Testes

```
npm install
npm test
```

Sobem um Postgres em memória, rodam todas as migrações e testam voto, resultado, permissões, módulo gerencial e as Edge
Functions (com o envio de e-mail simulado). Não tocam no dev nem na produção. No GitHub rodam antes de aplicar migrações.
O que é do próprio Supabase (login, Storage, cron, Vault) é imitado em `testes/supabase.sql`.

import { expect, test } from 'vitest';
import { usarBanco } from './banco.js';

const b = usarBanco();

test('as migrações criam a votação de 2026 com as 6 categorias e os pesos aprovados', async () => {
  const cats = await b.linhas('select codigo, max_itens, pesos, positiva from public.poll_categorias where poll_id = $1 order by ordem', [b.poll]);
  expect(cats).toEqual([
    { codigo: 'top10', max_itens: 10, pesos: [12, 10, 8, 7, 6, 5, 4, 3, 2, 1], positiva: true },
    { codigo: 'melhor_baf', max_itens: 1, pesos: [1], positiva: true },
    { codigo: 'melhor_wave', max_itens: 1, pesos: [1], positiva: true },
    { codigo: 'melhor_pack', max_itens: 1, pesos: [1], positiva: true },
    { codigo: 'melhor_prop', max_itens: 1, pesos: [1], positiva: true },
    { codigo: 'piores', max_itens: 3, pesos: [5, 4, 3], positiva: false },
  ]);
});

test('todas as figuras ativas são de 2026, têm imagem e nome', async () => {
  expect(await b.valor("select count(*)::int from public.figures where ativa and (ano <> 2026 or caminho_imagem is null or btrim(nome) = '')")).toBe(0);
  expect(await b.valor("select count(*)::int from public.figures where ativa and item_type = 'figure'")).toBeGreaterThan(100);
});

test('toda wave ou pack ativo tem figura, e cada figura aponta para a coleção certa', async () => {
  expect(await b.linhas(`select c.nome from public.colecoes c where c.ativa
    and not exists (select 1 from public.figures f where f.ativa and c.id in (f.wave_id, f.pack_id))`)).toEqual([]);
  expect(await b.linhas(`select f.id from public.figures f
    left join public.colecoes w on w.id = f.wave_id left join public.colecoes p on p.id = f.pack_id
    where f.wave is distinct from w.nome or f.pack is distinct from p.nome`)).toEqual([]);
});

test('mudar o texto da wave cria a coleção e religa a figura', async () => {
  const [f] = await b.ids('figure');
  await b.pg.query("update public.figures set wave = 'Wave de Teste' where id = $1", [f]);
  expect(await b.valor('select c.nome from public.figures f join public.colecoes c on c.id = f.wave_id where f.id = $1', [f])).toBe('Wave de Teste');
  await b.pg.query('update public.figures set wave = null where id = $1', [f]);
  expect(await b.valor('select wave_id from public.figures where id = $1', [f])).toBeNull();
});

test('o resultado não pode ser marcado para antes do encerramento', async () => {
  await expect(b.pg.query("update public.polls set resultado_em = encerra_em - interval '1 minute' where id = $1", [b.poll]))
    .rejects.toThrow('polls_resultado_depois_encerra');
});

test('o aviso de abertura fica agendado uma vez só, de hora em hora', async () => {
  expect(await b.linhas('select jobname, schedule from cron.job')).toEqual([{ jobname: 'aviso-abertura', schedule: '0 * * * *' }]);
});

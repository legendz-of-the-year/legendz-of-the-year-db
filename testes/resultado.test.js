import { describe, expect, test } from 'vitest';
import { usarBanco } from './banco.js';

const b = usarBanco();
const resultado = (categoria = 'top10', quem = 'anon') => b.como(quem, () => b.linhas(
  `select item_id::int as id, pontos, mencoes, colocacao::int as colocacao from public.resultado_categorias
    where categoria = $1 order by colocacao, item_id`, [categoria]));

// posições: { <id>: [posições recebidas] } → cada voto preenche as outras posições com figuras diferentes
async function votosNasPosicoes(posicoes) {
  const alvos = Object.keys(posicoes).map(Number);
  const enchimento = (await b.ids('figure', 120)).filter(id => !alvos.includes(id));
  for (const [id, lista] of Object.entries(posicoes)) {
    for (const pos of lista) {
      const top10 = [...enchimento.splice(0, pos - 1), Number(id)];
      await b.votar(await b.pessoa(), { top10 });
    }
  }
}

describe('pontos', () => {
  test('soma os pesos de todos os votos', async () => {
    const [x, y, z] = await b.ids('figure', 3);
    await b.votar(await b.pessoa(), { top10: [x, y, z] });
    await b.votar(await b.pessoa(), { top10: [y, x] });
    await b.votar(await b.pessoa(), { top10: [y] });
    await b.encerrar();
    expect(await resultado()).toEqual([
      { id: y, pontos: 34, mencoes: 3, colocacao: 1 },
      { id: x, pontos: 22, mencoes: 2, colocacao: 2 },
      { id: z, pontos: 8, mencoes: 1, colocacao: 3 },
    ]);
  });

  test('cada categoria tem a sua classificação: as Piores não descontam do Top 10', async () => {
    const [x, y] = await b.ids('figure', 2);
    await b.votar(await b.pessoa(), { top10: [x] });
    await b.votar(await b.pessoa(), { piores: [x, y] });
    await b.encerrar();
    expect(await resultado('top10')).toEqual([{ id: x, pontos: 12, mencoes: 1, colocacao: 1 }]);
    expect(await resultado('piores')).toEqual([
      { id: x, pontos: 5, mencoes: 1, colocacao: 1 }, { id: y, pontos: 4, mencoes: 1, colocacao: 2 }]);
  });

  test('mudar a escala de pesos não altera votos já salvos', async () => {
    const [x] = await b.ids('figure');
    await b.votar(await b.pessoa(), { top10: [x] });
    await b.pg.exec("update public.poll_categorias set pesos = '{20,10,8,7,6,5,4,3,2,1}' where codigo = 'top10'");
    await b.votar(await b.pessoa(), { top10: [x] });
    await b.encerrar();
    expect(await resultado()).toMatchObject([{ id: x, pontos: 32 }]);
  });
});

describe('desempate', () => {
  test('1º critério: mais vezes em 1º lugar', async () => {
    const [x, y] = await b.ids('figure', 2);
    await votosNasPosicoes({ [y]: [1], [x]: [3, 7] });         // 12 × 8+4
    await b.encerrar();
    const r = (await resultado()).filter(i => [x, y].includes(i.id));
    expect(r.map(i => i.pontos)).toEqual([12, 12]);
    expect(r.map(i => i.id)).toEqual([y, x]);
  });

  test('2º critério: em mais listas', async () => {
    const [x, y] = await b.ids('figure', 2);
    await votosNasPosicoes({ [x]: [2], [y]: [5, 7] });         // 10 × 6+4, ninguém em 1º
    await b.encerrar();
    const r = (await resultado()).filter(i => [x, y].includes(i.id));
    expect(r.map(i => i.pontos)).toEqual([10, 10]);
    expect(r.map(i => i.id)).toEqual([y, x]);
  });

  test('3º critério: mais vezes em 2º lugar', async () => {
    const [x, y] = await b.ids('figure', 2);
    await votosNasPosicoes({ [x]: [3, 5], [y]: [2, 7] });      // 8+6 × 10+4, duas listas cada
    await b.encerrar();
    const r = (await resultado()).filter(i => [x, y].includes(i.id));
    expect(r.map(i => i.pontos)).toEqual([14, 14]);
    expect(r.map(i => i.id)).toEqual([y, x]);
  });

  test('empate total: dividem a mesma colocação', async () => {
    const [x, y, z] = await b.ids('figure', 3);
    await b.votar(await b.pessoa(), { top10: [x, z] });
    await b.votar(await b.pessoa(), { top10: [y] });
    await b.encerrar();
    expect((await resultado()).map(i => [i.id, i.colocacao])).toEqual([[x, 1], [y, 1], [z, 3]]);
  });
});

describe('sigilo', () => {
  test('ninguém vê o resultado antes do encerramento; no encerramento todos veem', async () => {
    const ana = await b.pessoa();
    await b.votar(ana, { top10: await b.ids('figure') });
    for (const quem of ['anon', ana]) {
      expect(await resultado('top10', quem)).toEqual([]);
      expect(await b.como(quem, () => b.linhas('select * from public.resultado_geral'))).toEqual([]);
    }
    await b.encerrar();
    expect(await resultado('top10', 'anon')).toHaveLength(1);
  });

  test('voto anulado não conta', async () => {
    const ana = await b.pessoa(), [x, y] = await b.ids('figure', 2);
    await b.votar(ana, { top10: [x] });
    await b.votar(await b.pessoa(), { top10: [y] });
    await b.pg.query("insert into public.votos_anulados (poll_id, user_id, motivo) values ($1, $2, 'teste')", [b.poll, ana]);
    await b.encerrar();
    expect((await resultado()).map(i => i.id)).toEqual([y]);
  });
});

import { describe, expect, test } from 'vitest';
import { usarBanco } from './banco.js';

const b = usarBanco();
const PESOS_TOP10 = [12, 10, 8, 7, 6, 5, 4, 3, 2, 1];
const escolhasNoBanco = uid => b.valor(`select count(*)::int from public.ballot_escolhas e
  join public.ballots c on c.id = e.ballot_id where c.user_id = $1`, [uid]);

describe('salvar_voto: quem pode e quando', () => {
  test('sem login não vota', async () => {
    const top10 = await b.ids('figure');
    await expect(b.votar('anon', { top10 })).rejects.toMatchObject({ code: '42501' });
  });

  test('sem perfil não vota', async () => {
    const ana = await b.pessoa({ perfil: false });
    await expect(b.votar(ana, { top10: await b.ids('figure') })).rejects.toThrow('Escolha um apelido antes de votar.');
  });

  test('votação que não existe', async () => {
    const ana = await b.pessoa();
    await expect(b.rpc(ana, 'salvar_voto', 999999, {})).rejects.toThrow('Votação não encontrada.');
  });

  test('antes da abertura não vota; no instante da abertura já vota', async () => {
    const ana = await b.pessoa(), top10 = await b.ids('figure');
    await b.datas("now() + interval '1 second'", "now() + interval '1 day'");
    await expect(b.votar(ana, { top10 })).rejects.toThrow('A votação ainda não abriu.');
    await b.datas('now()', "now() + interval '1 day'");
    expect(await b.votar(ana, { top10 })).toHaveProperty('slug_publico');
  });

  test('no instante do encerramento já não vota, nem apaga o voto', async () => {
    const ana = await b.pessoa(), top10 = await b.ids('figure');
    await b.votar(ana, { top10 });
    await b.encerrar();
    await expect(b.votar(ana, { top10 })).rejects.toThrow('A votação está encerrada.');
    await expect(b.votar(ana, {})).rejects.toThrow('A votação está encerrada.');
    expect(await escolhasNoBanco(ana)).toBe(1);
  });
});

describe('salvar_voto: gravação', () => {
  test('voto completo grava a ordem e os pesos de cada posição', async () => {
    const ana = await b.pessoa(), figuras = await b.ids('figure', 13);
    const voto = {
      top10: figuras.slice(0, 10).reverse(), piores: figuras.slice(10),
      melhor_baf: await b.ids('baf'), melhor_prop: await b.ids('roleplay'),
      melhor_wave: await b.ids('wave'), melhor_pack: await b.ids('pack'),
    };
    const r = await b.votar(ana, voto);
    expect(r.slug_publico).toMatch(/^[0-9a-f]{16}$/);

    const pontos = await b.linhas(`select c.codigo, array_agg(e.pontos order by e.posicao) as pontos
      from public.ballot_escolhas e join public.poll_categorias c on c.id = e.categoria_id group by c.codigo`);
    expect(Object.fromEntries(pontos.map(p => [p.codigo, p.pontos]))).toEqual({
      top10: PESOS_TOP10, piores: [5, 4, 3], melhor_baf: [1], melhor_prop: [1], melhor_wave: [1], melhor_pack: [1],
    });
    expect(await b.rpc(ana, 'meu_voto', b.poll)).toMatchObject({ escolhas: voto, slug_publico: r.slug_publico });
  });

  test('todas as categorias são opcionais', async () => {
    const ana = await b.pessoa(), melhor_wave = await b.ids('wave');
    await b.votar(ana, { melhor_wave, top10: [] });
    expect((await b.rpc(ana, 'meu_voto', b.poll)).escolhas).toEqual({ melhor_wave });
  });

  test('reenviar não duplica: o voto novo substitui o anterior e o link continua o mesmo', async () => {
    const ana = await b.pessoa(), [f1, f2, f3] = await b.ids('figure', 3);
    const antes = await b.votar(ana, { top10: [f1, f2] });
    await b.votar(ana, { top10: [f1, f2] });
    const depois = await b.votar(ana, { top10: [f3], piores: [f1] });
    expect(depois.slug_publico).toBe(antes.slug_publico);
    expect(await b.valor('select count(*)::int from public.ballots where user_id = $1', [ana])).toBe(1);
    expect((await b.rpc(ana, 'meu_voto', b.poll)).escolhas).toEqual({ top10: [f3], piores: [f1] });
  });

  test('voto vazio apaga o voto', async () => {
    const ana = await b.pessoa();
    await b.votar(ana, { top10: await b.ids('figure') });
    expect(await b.votar(ana, {})).toBeNull();
    expect(await b.rpc(ana, 'meu_voto', b.poll)).toBeNull();
  });

  test('voto recusado não estraga o voto que já estava salvo', async () => {
    const ana = await b.pessoa(), [f1, f2] = await b.ids('figure', 2);
    await b.votar(ana, { top10: [f1] });
    await expect(b.votar(ana, { top10: [f2, f2] })).rejects.toThrow('Item repetido');
    expect((await b.rpc(ana, 'meu_voto', b.poll)).escolhas).toEqual({ top10: [f1] });
  });
});

describe('salvar_voto: o que é recusado', () => {
  test('mais itens do que a categoria aceita', async () => {
    const ana = await b.pessoa(), figuras = await b.ids('figure', 11);
    await expect(b.votar(ana, { top10: figuras })).rejects.toThrow('Top 10 figuras aceita no máximo 10');
    await expect(b.votar(ana, { piores: figuras.slice(0, 4) })).rejects.toThrow('Piores figuras aceita no máximo 3');
    await expect(b.votar(ana, { melhor_wave: await b.ids('wave', 2) })).rejects.toThrow('Melhor wave aceita no máximo 1');
  });

  test('a mesma figura no Top 10 e nas Piores', async () => {
    const ana = await b.pessoa(), [f1, f2] = await b.ids('figure', 2);
    await expect(b.votar(ana, { top10: [f1, f2], piores: [f2] })).rejects.toThrow('não pode estar no Top 10 e nas Piores');
  });

  test('item do tipo errado para a categoria', async () => {
    const ana = await b.pessoa();
    const [figura] = await b.ids('figure'), [baf] = await b.ids('baf'), [prop] = await b.ids('roleplay');
    const [wave] = await b.ids('wave'), [pack] = await b.ids('pack');
    for (const voto of [{ top10: [baf] }, { top10: [prop] }, { piores: [baf] }, { melhor_baf: [figura] },
      { melhor_prop: [figura] }, { melhor_wave: [pack] }, { melhor_pack: [wave] }]) {
      await expect(b.votar(ana, voto), JSON.stringify(voto)).rejects.toThrow('não pode ser votado');
    }
  });

  test('item inexistente, inativo, de outro ano ou de outra linha', async () => {
    const ana = await b.pessoa(), [inativa, velha, outra] = await b.ids('figure', 3);
    await b.pg.query('update public.figures set ativa = false where id = $1', [inativa]);
    await b.pg.query('update public.figures set ano = 2025 where id = $1', [velha]);
    await b.pg.query("update public.figures set linha = 'Mafex' where id = $1", [outra]);
    for (const id of [999999999, inativa, velha, outra]) {
      await expect(b.votar(ana, { top10: [id] }), String(id)).rejects.toThrow('não pode ser votado');
    }
    const [wave] = await b.ids('wave');
    await b.pg.query('update public.colecoes set ativa = false where id = $1', [wave]);
    await expect(b.votar(ana, { melhor_wave: [wave] })).rejects.toThrow('não pode ser votado');
  });

  test('formato inválido', async () => {
    const ana = await b.pessoa(), [f] = await b.ids('figure');
    await expect(b.votar(ana, { melhor_lancamento: [f] })).rejects.toThrow('Categoria inválida');
    await expect(b.votar(ana, { top10: f })).rejects.toThrow('Formato inválido');
    for (const item of [String(f), 1.5, -1, null, { id: f }]) {
      await expect(b.votar(ana, { top10: [item] }), JSON.stringify(item)).rejects.toThrow('Item inválido');
    }
    for (const voto of ['[]', '"x"', 'null']) {
      await expect(b.como(ana, () => b.pg.query(`select public.salvar_voto(${b.poll}, '${voto}'::jsonb)`)), voto).rejects.toThrow('Formato de voto inválido');
    }
  });

  test('mais de 10 salvamentos por minuto na mesma conta; depois de um minuto libera', async () => {
    const ana = await b.pessoa(), bia = await b.pessoa(), top10 = await b.ids('figure');
    for (let i = 0; i < 10; i++) await b.votar(ana, { top10 });
    await expect(b.votar(ana, { top10 })).rejects.toThrow('Muitas tentativas');
    await b.votar(bia, { top10 }); // o freio é por conta
    await b.pg.query("update public.voto_controle set janela_inicio = now() - interval '61 seconds' where user_id = $1", [ana]);
    await b.votar(ana, { top10 });
  });
});

describe('meu_voto e voto_publico', () => {
  test('quem não votou recebe null, e ninguém recebe o voto de outra pessoa', async () => {
    const ana = await b.pessoa(), bia = await b.pessoa();
    await b.votar(ana, { top10: await b.ids('figure') });
    expect(await b.rpc(bia, 'meu_voto', b.poll)).toBeNull();
  });

  test('o link público abre sem login, em ordem, e não traz e-mail nem id', async () => {
    const ana = await b.pessoa({ email: 'segredo@exemplo.test', apelido: 'Ana' });
    const [f1, f2] = await b.ids('figure', 2), [wave] = await b.ids('wave');
    const { slug_publico } = await b.votar(ana, { melhor_wave: [wave], top10: [f2, f1] });
    const v = await b.rpc('anon', 'voto_publico', slug_publico);
    const nome = id => b.valor('select nome from public.figures where id = $1', [id]);
    expect(v.categorias.map(c => c.codigo)).toEqual(['top10', 'melhor_wave']);
    expect(v.categorias[0].itens.map(i => i.nome)).toEqual([await nome(f2), await nome(f1)]);
    expect(Object.keys(v).sort()).toEqual(['apelido', 'atualizado_em', 'avatar_path', 'categorias', 'votacao']);
    expect(JSON.stringify(v)).not.toContain('segredo@');
    expect(JSON.stringify(v)).not.toContain(ana);
  });

  test('link errado ou de voto apagado não devolve nada', async () => {
    const ana = await b.pessoa();
    const { slug_publico } = await b.votar(ana, { top10: await b.ids('figure') });
    for (const slug of ['', 'x', '0000000000000000', slug_publico.toUpperCase() + 'Z', '%']) {
      expect(await b.rpc('anon', 'voto_publico', slug), slug).toBeNull();
    }
    await b.votar(ana, {});
    expect(await b.rpc('anon', 'voto_publico', slug_publico)).toBeNull();
  });
});

import { describe, expect, test } from 'vitest';
import { usarBanco } from './banco.js';

const b = usarBanco();
const negado = { code: '42501' };
const NINGUEM = '00000000-0000-0000-0000-000000000000';
const auditoria = () => b.linhas('select acao, quem, alvo from public.auditoria order by id');

// Toda função do módulo, com argumentos válidos. O teste abaixo falha se nascer uma admin_* fora desta lista.
const SO_DONO = {
  admin_registrados: () => [b.poll, '', 'todos', 50, 0],
  admin_acessos: () => [],
  admin_liberar_acesso: () => ['x@exemplo.test'],
  admin_remover_acesso: () => [NINGUEM],
  admin_numeros: () => [b.poll],
  admin_suspeitos: () => [b.poll],
  admin_anular_voto: () => [b.poll, NINGUEM, 'motivo'],
  admin_restaurar_voto: () => [b.poll, NINGUEM],
  admin_trocar_apelido: () => [NINGUEM],
  admin_remover_foto: () => [NINGUEM],
  admin_definir_datas: () => [b.poll, '2027-01-01 00:00', '2027-02-01 00:00', null],
  admin_encerrar_agora: () => [b.poll],
  admin_reabrir: () => [b.poll, '2099-01-01 00:00', null],
  admin_lembrete_previa: () => [b.poll],
  admin_lembrete_iniciar: () => [b.poll],
  admin_auditoria: () => [50, 0],
};

describe('quem acessa', () => {
  test('a lista de funções do módulo está completa', async () => {
    const r = await b.linhas("select proname from pg_proc where pronamespace = 'public'::regnamespace and proname like 'admin\\_%'");
    expect(r.map(f => f.proname).sort()).toEqual([...Object.keys(SO_DONO), 'admin_papel', 'admin_classificacao'].sort());
  });

  test('funções de dono recusam visitante, conta comum e quem só vê a classificação', async () => {
    const comum = await b.pessoa(), leitor = await b.admin('classificacao');
    for (const [nome, args] of Object.entries(SO_DONO)) {
      for (const quem of ['anon', comum, leitor]) await expect(b.rpc(quem, nome, ...args()), nome).rejects.toMatchObject(negado);
    }
    expect(await auditoria()).toEqual([]);
  });

  test('a prévia da classificação abre para dono e leitor, e para mais ninguém', async () => {
    const [x] = await b.ids('figure');
    await b.votar(await b.pessoa(), { top10: [x] });
    for (const papel of ['dono', 'classificacao']) {
      const cats = await b.rpc(await b.admin(papel), 'admin_classificacao', b.poll);
      expect(cats).toHaveLength(6);
      expect(cats[0].itens).toMatchObject([{ colocacao: 1, pontos: 12, mencoes: 1, primeiros: 1 }]);
    }
    for (const quem of ['anon', await b.pessoa()]) await expect(b.rpc(quem, 'admin_classificacao', b.poll)).rejects.toMatchObject(negado);
  });

  test('admin_papel diz o papel de cada um', async () => {
    expect(await b.rpc(await b.admin('dono'), 'admin_papel')).toBe('dono');
    expect(await b.rpc(await b.admin('classificacao'), 'admin_papel')).toBe('classificacao');
    expect(await b.rpc(await b.pessoa(), 'admin_papel')).toBeNull();
    await expect(b.rpc('anon', 'admin_papel')).rejects.toMatchObject(negado);
  });

  test('liberar e remover acesso', async () => {
    const dono = await b.admin(), ana = await b.pessoa({ email: 'ana@exemplo.test' });
    await b.pessoa({ email: 'pendente@exemplo.test', confirmado: false });
    await b.rpc(dono, 'admin_liberar_acesso', '  ANA@exemplo.test ');
    expect(await b.rpc(ana, 'admin_papel')).toBe('classificacao');
    await expect(b.rpc(dono, 'admin_liberar_acesso', 'ana@exemplo.test')).rejects.toThrow('já tem acesso');
    for (const email of ['ninguem@exemplo.test', 'pendente@exemplo.test']) {
      await expect(b.rpc(dono, 'admin_liberar_acesso', email)).rejects.toThrow('não está registrado');
    }
    await b.rpc(dono, 'admin_remover_acesso', ana);
    expect(await b.rpc(ana, 'admin_papel')).toBeNull();
    await expect(b.rpc(dono, 'admin_remover_acesso', dono)).rejects.toThrow('não pode ser removido');
    expect(await auditoria()).toEqual([{ acao: 'acesso_liberado', quem: dono, alvo: ana }, { acao: 'acesso_removido', quem: dono, alvo: ana }]);
  });
});

describe('registrados e números', () => {
  test('busca, filtros e páginas', async () => {
    const dono = await b.admin(), top10 = await b.ids('figure');
    const ana = await b.pessoa({ email: 'ana@exemplo.test', apelido: 'Wolverine' }), bia = await b.pessoa({ email: 'bia@exemplo.test' });
    await b.votar(ana, { top10 });
    await b.votar(bia, { top10 });
    await b.rpc(dono, 'admin_anular_voto', b.poll, bia, 'teste');
    const lista = async (busca, filtro, limite = 50, pagina = 0) => {
      const r = await b.rpc(dono, 'admin_registrados', b.poll, busca, filtro, limite, pagina);
      return { total: r.total, ids: r.itens.map(i => i.id) };
    };
    expect(await lista('wolver', 'todos')).toEqual({ total: 1, ids: [ana] });
    expect(await lista('BIA@', 'todos')).toEqual({ total: 1, ids: [bia] });
    expect((await lista('', 'votou')).ids.sort()).toEqual([ana, bia].sort());
    expect((await lista('', 'nao_votou')).ids).toEqual([dono]);
    expect((await lista('', 'anulado')).ids).toEqual([bia]);
    const paginas = [await lista('', 'todos', 2, 0), await lista('', 'todos', 2, 2)];
    expect(paginas.map(p => [p.total, p.ids.length])).toEqual([[3, 2], [3, 1]]);
    expect(new Set(paginas.flatMap(p => p.ids)).size).toBe(3);
    await expect(lista('', 'qualquer')).rejects.toThrow('Filtro inválido');
  });

  test('nem o dono vê em quem a pessoa votou', async () => {
    const dono = await b.admin(), ana = await b.pessoa(), [f] = await b.ids('figure');
    await b.votar(ana, { top10: [f] });
    const nome = await b.valor('select nome from public.figures where id = $1', [f]);
    for (const [fn, ...args] of [['admin_registrados', b.poll, '', 'todos', 50, 0], ['admin_suspeitos', b.poll], ['admin_auditoria', 50, 0]]) {
      expect(JSON.stringify(await b.rpc(dono, fn, ...args)), fn).not.toContain(nome);
    }
    expect(await b.como(dono, () => b.linhas('select * from public.ballot_escolhas'))).toEqual([]);
  });

  test('números', async () => {
    const dono = await b.admin(), ana = await b.pessoa({ aviso: true });
    await b.pessoa({ confirmado: false });
    await b.votar(ana, { top10: await b.ids('figure') });
    await b.rpc(dono, 'admin_anular_voto', b.poll, ana, 'teste');
    const n = await b.rpc(dono, 'admin_numeros', b.poll);
    expect(n).toMatchObject({ registrados: 2, nao_confirmados: 1, votantes: 1, anulados: 1, avisos: 1 });
    expect(n.cadastros_dia).toMatchObject([{ n: 2 }]);
    expect(n.votos_dia).toMatchObject([{ n: 1 }]);
  });
});

describe('suspeitos', () => {
  const tipos = async dono => (await b.rpc(dono, 'admin_suspeitos', b.poll)).map(g => [g.tipo, g.total]);
  // contas bem espaçadas, para não virar rajada
  const espacada = i => b.pessoa({ criada: `now() - interval '${i + 1} hours'` });

  test('rajada: 5 contas com até 60 s entre elas; 4 não contam', async () => {
    const dono = await b.admin();
    const criar = i => b.pessoa({ criada: `now() - interval '1 day' + interval '${i * 60} seconds'` });
    for (let i = 0; i < 4; i++) await criar(i);
    expect(await tipos(dono)).toEqual([]);
    await criar(4);
    expect(await tipos(dono)).toEqual([['rajada', 5]]);
  });

  test('votos idênticos: só com 6 ou mais escolhas e na mesma ordem', async () => {
    const dono = await b.admin(), f = await b.ids('figure', 6);
    const [p1, p2, p3, p4, p5] = await Promise.all([0, 1, 2, 3, 4].map(espacada));
    await b.votar(p1, { top10: f.slice(0, 5) });
    await b.votar(p2, { top10: f.slice(0, 5) });
    await b.votar(p3, { top10: f });
    await b.votar(p4, { top10: [...f].reverse() });
    expect(await tipos(dono)).toEqual([]);
    await b.votar(p5, { top10: f });
    expect(await tipos(dono)).toEqual([['identico', 2]]);
  });

  test('o voto do admin fica fora da comparação', async () => {
    const dono = await b.admin(), top10 = await b.ids('figure', 6);
    await b.votar(await espacada(1), { top10 });
    await b.votar(dono, { top10 });
    expect(await tipos(dono)).toEqual([]);
  });
});

describe('anular e restaurar voto', () => {
  const posicoes = async dono => (await b.rpc(dono, 'admin_classificacao', b.poll))[0].itens.length;

  test('anulado sai da conta mesmo se a pessoa votar de novo; restaurado volta', async () => {
    const dono = await b.admin(), ana = await b.pessoa(), top10 = await b.ids('figure');
    await b.votar(ana, { top10 });
    await b.rpc(dono, 'admin_anular_voto', b.poll, ana, ' voto de robô ');
    expect(await posicoes(dono)).toBe(0);
    await b.votar(ana, {});
    await b.votar(ana, { top10 });
    expect(await posicoes(dono)).toBe(0);
    await b.rpc(dono, 'admin_restaurar_voto', b.poll, ana);
    expect(await posicoes(dono)).toBe(1);
    expect((await auditoria()).map(a => a.acao)).toEqual(['voto_anulado', 'voto_restaurado']);
  });

  test('o que é recusado', async () => {
    const dono = await b.admin(), ana = await b.pessoa();
    await expect(b.rpc(dono, 'admin_anular_voto', b.poll, ana, 'motivo')).rejects.toThrow('não tem voto salvo');
    await b.votar(ana, { top10: await b.ids('figure') });
    for (const motivo of ['', '  ab  ', 'x'.repeat(301), null]) {
      await expect(b.rpc(dono, 'admin_anular_voto', b.poll, ana, motivo)).rejects.toThrow('Escreva o motivo');
    }
    await expect(b.rpc(dono, 'admin_restaurar_voto', b.poll, ana)).rejects.toThrow('não está anulado');
    await b.rpc(dono, 'admin_anular_voto', b.poll, ana, 'motivo');
    await expect(b.rpc(dono, 'admin_anular_voto', b.poll, ana, 'motivo')).rejects.toThrow('já está anulado');
  });
});

describe('moderação', () => {
  test('trocar apelido registra uma vez só', async () => {
    const dono = await b.admin(), ana = await b.pessoa({ apelido: 'Ofensa' });
    await b.rpc(dono, 'admin_trocar_apelido', ana);
    await b.rpc(dono, 'admin_trocar_apelido', ana);
    expect(await b.valor('select apelido from public.perfis where user_id = $1', [ana])).toBe('Participante');
    expect(await auditoria()).toHaveLength(1);
    await expect(b.rpc(dono, 'admin_trocar_apelido', NINGUEM)).rejects.toThrow('não tem perfil');
  });

  test('remover foto limpa o perfil e devolve só os arquivos da pessoa', async () => {
    const dono = await b.admin(), ana = await b.pessoa(), bia = await b.pessoa();
    for (const p of [ana, bia]) await b.pg.query("insert into storage.objects (bucket_id, name) values ('avatares', $1)", [`${p}/foto.webp`]);
    await b.pg.query('update public.perfis set avatar_path = $2 where user_id = $1', [ana, `${ana}/foto.webp`]);
    expect(await b.rpc(dono, 'admin_remover_foto', ana)).toEqual([`${ana}/foto.webp`]);
    expect(await b.valor('select avatar_path from public.perfis where user_id = $1', [ana])).toBeNull();
    // o arquivo é apagado pela tela: o dono pode, quem só vê a classificação não
    const apagar = quem => b.como(quem, () => b.linhas('delete from storage.objects where name = $1 returning name', [`${ana}/foto.webp`]));
    expect(await apagar(await b.admin('classificacao'))).toEqual([]);
    expect(await apagar(dono)).toHaveLength(1);
  });
});

describe('datas da votação', () => {
  const poll = () => b.linhas(`select abre_em at time zone 'UTC' as abre, encerra_em at time zone 'UTC' as encerra from public.polls where id = ${b.poll}`);
  const utc = d => new Date(d).toISOString();

  test('a data digitada vale no horário de Brasília', async () => {
    const dono = await b.admin();
    await b.rpc(dono, 'admin_definir_datas', b.poll, '2027-01-01 00:00', '2027-02-01 00:00', '2027-02-01 00:00');
    expect(await b.valor(`select to_char(abre_em at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' | ' || to_char(encerra_em at time zone 'UTC', 'YYYY-MM-DD HH24:MI')
      from public.polls where id = ${b.poll}`)).toBe('2027-01-01 03:00 | 2027-02-01 03:00');
    expect((await auditoria()).map(a => a.acao)).toEqual(['datas_alteradas']);
  });

  test('datas fora de ordem são recusadas', async () => {
    const dono = await b.admin();
    const definir = (...d) => b.rpc(dono, 'admin_definir_datas', b.poll, ...d);
    await expect(definir('2027-02-01 00:00', '2027-01-01 00:00', null)).rejects.toThrow('depois da abertura');
    await expect(definir('2027-01-01 00:00', '2027-01-01 00:00', null)).rejects.toThrow('depois da abertura');
    await expect(definir('2027-01-01 00:00', '2027-02-01 00:00', '2027-01-31 23:59')).rejects.toThrow('antes do encerramento');
    await expect(definir(null, '2027-02-01 00:00', null)).rejects.toThrow('Informe a abertura');
  });

  test('encerrar agora trava o voto e libera o resultado; reabrir esconde de novo', async () => {
    const dono = await b.admin(), ana = await b.pessoa(), top10 = await b.ids('figure');
    const publico = () => b.como('anon', () => b.linhas('select * from public.resultado_categorias'));
    await b.votar(ana, { top10 });
    await expect(b.rpc(dono, 'admin_reabrir', b.poll, '2099-01-01 00:00', null)).rejects.toThrow('não está encerrada');
    await b.rpc(dono, 'admin_encerrar_agora', b.poll);
    await expect(b.votar(ana, { top10 })).rejects.toThrow('encerrada');
    expect(await publico()).toHaveLength(1);
    await expect(b.rpc(dono, 'admin_encerrar_agora', b.poll)).rejects.toThrow('não está aberta');
    await expect(b.rpc(dono, 'admin_reabrir', b.poll, '2020-01-01 00:00', null)).rejects.toThrow('no futuro');
    const [antes] = await poll();
    await b.rpc(dono, 'admin_reabrir', b.poll, '2099-01-01 00:00', null);
    expect(utc((await poll())[0].abre)).toBe(utc(antes.abre));
    expect(await publico()).toEqual([]);
    await b.votar(ana, { top10 });
  });
});

describe('histórico', () => {
  test('mais novo primeiro, com e-mail de quem fez', async () => {
    const dono = await b.admin(), ana = await b.pessoa({ email: 'ana@exemplo.test' });
    await b.rpc(dono, 'admin_liberar_acesso', 'ana@exemplo.test');
    await b.rpc(dono, 'admin_remover_acesso', ana);
    const h = await b.rpc(dono, 'admin_auditoria', 1, 0);
    expect(h.total).toBe(2);
    expect(h.itens).toMatchObject([{ acao: 'acesso_removido', alvo: 'ana@exemplo.test' }]);
    expect(h.itens[0].quem).toBe(await b.valor('select email from auth.users where id = $1', [dono]));
  });
});

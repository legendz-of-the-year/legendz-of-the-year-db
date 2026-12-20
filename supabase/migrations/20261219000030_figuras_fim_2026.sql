-- 30: figuras lançadas no fim de 2026 que faltavam (Rodrigo, 19/12/2026: "conte tudo como lançamento").
-- X-Men '97 Wave 4 (Amazon BR com entrega em 29/12), Mini Comics Series III (em estoque desde 07/12),
-- 2-pack Starfox & Champion of the Universe e Phoenix (Black Costume), brinde do Marvel Unlimited.
-- Imagens ficam para depois (caminho_imagem null = placeholder no site).

insert into public.figures (id, nome, linha, onda, pack, item_type, ano, caminho_imagem, fonte_url, ativa, wave)
overriding system value values
  -- X-Men '97 Wave 4 (lançadas juntas = wave)
  (1550, 'Havok (X-Men ''97)',            'Marvel Legends', 'X-Men ''97 Wave 4 - 2026', null, 'figure', 2026, null, 'https://toyhypeusa.com/2026/10/21/hasbro-marvel-legends-series-xmen-97-wave-4-figures-pre-orders/', true, 'X-Men ''97 Wave 4'),
  (1551, 'Polaris (X-Men ''97)',          'Marvel Legends', 'X-Men ''97 Wave 4 - 2026', null, 'figure', 2026, null, 'https://toyhypeusa.com/2026/10/21/hasbro-marvel-legends-series-xmen-97-wave-4-figures-pre-orders/', true, 'X-Men ''97 Wave 4'),
  (1552, 'Jean Grey (X-Men ''97)',        'Marvel Legends', 'X-Men ''97 Wave 4 - 2026', null, 'figure', 2026, null, 'https://toyhypeusa.com/2026/10/21/hasbro-marvel-legends-series-xmen-97-wave-4-figures-pre-orders/', true, 'X-Men ''97 Wave 4'),
  (1553, 'Cyclops (X-Men ''97)',          'Marvel Legends', 'X-Men ''97 Wave 4 - 2026', null, 'figure', 2026, null, 'https://toyhypeusa.com/2026/10/21/hasbro-marvel-legends-series-xmen-97-wave-4-figures-pre-orders/', true, 'X-Men ''97 Wave 4'),
  (1554, 'Death (Gambit) (X-Men ''97)',   'Marvel Legends', 'X-Men ''97 Wave 4 - 2026', null, 'figure', 2026, null, 'https://toyhypeusa.com/2026/10/21/hasbro-marvel-legends-series-xmen-97-wave-4-figures-pre-orders/', true, 'X-Men ''97 Wave 4'),
  (1555, 'Vindicator (X-Men ''97)',       'Marvel Legends', 'X-Men ''97 Wave 4 - 2026', null, 'figure', 2026, null, 'https://lylesmoviefiles.com/2026/12/14/marvel-legends-x-men-97-vindicator/', true, 'X-Men ''97 Wave 4'),
  -- Mini Comics Series III (lançadas juntas = wave)
  (1556, 'Hawkeye (Mini Comics)',                 'Marvel Legends', 'Mini Comics Series III - 2026', null, 'figure', 2026, null, 'https://toyhypeusa.com/2026/12/07/hasbro-marvel-legends-series-mini-comics-wave-3-figures-available-now/', true, 'Mini Comics Series III'),
  (1557, 'Spider-Man (Doom Suit)',                'Marvel Legends', 'Mini Comics Series III - 2026', null, 'figure', 2026, null, 'https://toyhypeusa.com/2026/12/07/hasbro-marvel-legends-series-mini-comics-wave-3-figures-available-now/', true, 'Mini Comics Series III'),
  (1558, 'Acroyear',                              'Marvel Legends', 'Mini Comics Series III - 2026', null, 'figure', 2026, null, 'https://toyhypeusa.com/2026/12/07/hasbro-marvel-legends-series-mini-comics-wave-3-figures-available-now/', true, 'Mini Comics Series III'),
  (1559, 'Elektra (Mini Comics)',                 'Marvel Legends', 'Mini Comics Series III - 2026', null, 'figure', 2026, null, 'https://toyhypeusa.com/2026/12/07/hasbro-marvel-legends-series-mini-comics-wave-3-figures-available-now/', true, 'Mini Comics Series III'),
  (1560, 'Captain America (Earth X)',             'Marvel Legends', 'Mini Comics Series III - 2026', null, 'figure', 2026, null, 'https://toyhypeusa.com/2026/12/07/hasbro-marvel-legends-series-mini-comics-wave-3-figures-available-now/', true, 'Mini Comics Series III'),
  (1561, 'Elsa Bloodstone',                       'Marvel Legends', 'Mini Comics Series III - 2026', null, 'figure', 2026, null, 'https://toyhypeusa.com/2026/12/07/hasbro-marvel-legends-series-mini-comics-wave-3-figures-available-now/', true, 'Mini Comics Series III'),
  -- 2-pack: cada figura é um item
  (1562, 'Starfox',                       'Marvel Legends', '2-pack - 2026', 'Starfox & Champion of the Universe 2-pack', 'figure', 2026, null, 'https://toyhypeusa.com/2026/02/03/hasbro-marvel-legends-series-marvels-starfox-champion-of-the-universe-figures-review/', true, null),
  (1563, 'Champion of the Universe',      'Marvel Legends', '2-pack - 2026', 'Starfox & Champion of the Universe 2-pack', 'figure', 2026, null, 'https://toyhypeusa.com/2026/02/03/hasbro-marvel-legends-series-marvels-starfox-champion-of-the-universe-figures-review/', true, null),
  -- Exclusivo
  (1564, 'Phoenix (Black Costume)',       'Marvel Legends', 'Exclusivo Marvel Unlimited - 2026', null, 'figure', 2026, null, 'https://www.actionfigure411.com/marvel/marvel-legends-marvel-unlimited-phoenix-retro-14376.php', true, null)
on conflict (id) do nothing;

select setval(pg_get_serial_sequence('public.figures', 'id'), greatest((select max(id) from public.figures), 1));

-- 31: imagens das 15 figuras do fim de 2026 (aprovadas pelo Rodrigo em 19/12). Arquivos em R2 2026/figures/<id>.jpg.
update public.figures set caminho_imagem = '2026/figures/' || id || '.jpg' where id between 1550 and 1564;

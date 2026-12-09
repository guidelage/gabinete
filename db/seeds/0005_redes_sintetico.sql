-- Seed SINTÉTICO do cockpit de redes (só dev/teste: o aplicar_seeds.py recusa rodar fora de GABINETE_ENVIRONMENT=dev).
-- Números 100% fictícios e determinísticos (sem random), para o cockpit abrir "vivo" no ambiente local. Nada daqui
-- representa o desempenho real do mandato. Os quatro canais já nascem na migration 0033; aqui só entram o @handle de
-- exemplo (domínio .invalid), 120 dias de snapshots e 10 publicações por rede. Idempotente.

UPDATE social.canal
   SET handle = coalesce(handle, 'exemplo_' || rede),
       url = coalesce(url, 'https://exemplo.invalid/' || rede)
 WHERE handle IS NULL OR url IS NULL;

INSERT INTO social.metrica_diaria (canal_id, data, seguidores, impressoes, alcance, visualizacoes, interacoes, cliques)
SELECT c.id,
       d.dia,
       -- seguidores: base da rede + crescimento diário (acumulado até o dia)
       b.seguidores + d.i * b.crescimento + (d.i / 7) * 3,
       -- impressões do dia: base com ondulação semanal e uma tendência de alta
       round(b.impressoes * (1 + 0.35 * sin(d.i / 3.0) + 0.004 * d.i))::bigint,
       round(b.impressoes * 0.62 * (1 + 0.30 * sin(d.i / 3.0 + 0.5) + 0.004 * d.i))::bigint,
       round(b.impressoes * 0.40 * (1 + 0.40 * sin(d.i / 2.5) + 0.003 * d.i))::bigint,
       round(b.impressoes * 0.045 * (1 + 0.30 * sin(d.i / 4.0 + 1) + 0.004 * d.i))::bigint,
       round(b.impressoes * 0.006 * (1 + 0.50 * sin(d.i / 3.5 + 2)))::bigint
  FROM social.canal c
  JOIN (VALUES ('instagram', 48200, 38, 41000),
               ('tiktok',    21500, 55, 62000),
               ('youtube',   12800, 14, 18000),
               ('x',         33700, 9,  27000)) AS b (rede, seguidores, crescimento, impressoes) ON b.rede = c.rede
 CROSS JOIN LATERAL (SELECT i, core.data_local(now()) - (119 - i) AS dia FROM generate_series(0, 119) AS i) AS d
ON CONFLICT (canal_id, data) DO NOTHING;

INSERT INTO social.publicacao (id, canal_id, titulo, formato, publicado_em, impressoes, alcance, curtidas,
                               comentarios, compartilhamentos, salvamentos, url_externa)
SELECT md5('seed-redes-' || c.rede || '-' || n.n)::uuid,
       c.id,
       '[Sintético] ' || initcap(f.formato) || ' ' || n.n || ' em ' || c.nome,
       f.formato,
       now() - (n.n * interval '3 days') - interval '2 hours',
       round(b.base * (0.6 + ((n.n * 37) % 11) / 5.0))::bigint,
       round(b.base * 0.6 * (0.6 + ((n.n * 37) % 11) / 5.0))::bigint,
       round(b.base * 0.05 * (0.5 + ((n.n * 53) % 9) / 4.0))::bigint,
       round(b.base * 0.004 * (0.5 + ((n.n * 29) % 7) / 3.0))::bigint,
       round(b.base * 0.008 * (0.5 + ((n.n * 41) % 8) / 3.0))::bigint,
       round(b.base * 0.012 * (0.5 + ((n.n * 17) % 6) / 3.0))::bigint,
       'https://exemplo.invalid/' || c.rede || '/' || n.n
  FROM social.canal c
  JOIN (VALUES ('instagram', 30000), ('tiktok', 45000), ('youtube', 14000), ('x', 20000)) AS b (rede, base)
    ON b.rede = c.rede
 CROSS JOIN generate_series(1, 10) AS n (n)
 CROSS JOIN LATERAL (
   SELECT (CASE c.rede
             WHEN 'instagram' THEN (ARRAY['reels', 'carrossel', 'post'])[1 + n.n % 3]
             WHEN 'tiktok' THEN 'video'
             WHEN 'youtube' THEN (ARRAY['short', 'video'])[1 + n.n % 2]
             ELSE (ARRAY['thread', 'post'])[1 + n.n % 2] END) AS formato) AS f
ON CONFLICT (id) DO NOTHING;

-- Só E2E, só no banco descartável do projeto gabinete-e2e: liga os dois usuários sintéticos do seed ao emissor do Dex do E2E
-- (http://localhost:15556/dex). O 0001_sintetico.sql liga ao emissor do dev (5556); o `sub` é o mesmo, porque o Dex o deriva
-- do userID e do conector, não do emissor. Sem dado real.
INSERT INTO core.identidade_externa (usuario_id, emissor, sub) VALUES
  ('00000000-0000-4000-8000-000000000002', 'http://localhost:15556/dex', 'CgpkZXYtY2hlZmlhEgVsb2NhbA'),   -- dev-chefia
  ('00000000-0000-4000-8000-000000000004', 'http://localhost:15556/dex', 'CgxkZXYtYXNzZXNzb3ISBWxvY2Fs')   -- dev-assessor
ON CONFLICT DO NOTHING;

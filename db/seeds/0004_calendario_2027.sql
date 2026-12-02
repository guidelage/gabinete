-- Calendário oficial de 2027 do gabinete (sede na cidade do Rio de Janeiro). Idempotente. Rode como app_migrator.
--
-- Regra de carga (ver docs/dados/calendario-e-sla.md):
--   * só entra data com a norma citada e o link oficial; nada é inventado nem deduzido;
--   * feriado estadual só depois de conferido o desfecho da ADI no STF;
--   * feriado municipal só com a lei municipal do Rio confirmada no texto;
--   * ponto facultativo só com ato da ALERJ (nenhum carregado: não há ato da Mesa publicado para 2027 na conferência
--     de 30/11/2026). Decreto do Executivo estadual não vale para a Assembleia.
-- Fora, de propósito: Sexta-feira da Paixão (26/03/2027). A Lei federal 9.093/1995, art. 2º, a deixa para lei
-- municipal, e a Lei municipal 5.146/2010, art. 8º (a consolidação dos feriados do Rio), não a inclui. Sem lei do
-- Rio confirmada, o dia segue útil até a fonte aparecer (lei municipal ou ato da ALERJ).
-- Páscoa de 2027: 28/03 (Carnaval = Páscoa - 47 dias; Corpus Christi = Páscoa + 60 dias; conferido pelo teste).
--
-- A portaria federal de feriados e pontos facultativos de 2027 (MGI) ainda não saiu na conferência; ela não
-- muda esta lista, porque ponto facultativo federal não vale para a ALERJ.
--
-- Mudar uma linha aqui recalcula o SLA dos cards abertos e gera evento de auditoria (0011).

INSERT INTO core.calendario (data, util, natureza, abrangencia, descricao, fonte, fonte_url) VALUES
  ('2027-01-01', false, 'feriado', 'nacional', 'Confraternização Universal',
   'Lei federal 662/1949, art. 1º (redação da Lei 10.607/2002)', 'https://www.planalto.gov.br/ccivil_03/leis/l0662.htm'),
  ('2027-01-20', false, 'feriado', 'municipal_rio', 'Dia de São Sebastião, padroeiro da Cidade do Rio de Janeiro',
   'Lei municipal (Rio de Janeiro) 5.146/2010, art. 8º, I',
   'https://aplicnt.camara.rj.gov.br/APL/Legislativos/contlei.nsf/50ad008247b8f030032579ea0073d588/16c43624769762c003257706007313af?OpenDocument'),
  ('2027-02-09', false, 'feriado', 'estadual_rj', 'Terça-feira de Carnaval',
   'Lei estadual RJ 5.243/2008, art. 1º (em vigor; ADI 4.131 não conhecida pelo STF em 21/09/2018)',
   'https://alerjln1.alerj.rj.gov.br/contlei.nsf/f25edae7e64db53b032564fe005262ef/063f7c027766eab48325744a007a4ab0?OpenDocument'),
  ('2027-04-21', false, 'feriado', 'nacional', 'Tiradentes',
   'Lei federal 662/1949, art. 1º (redação da Lei 10.607/2002)', 'https://www.planalto.gov.br/ccivil_03/leis/l0662.htm'),
  ('2027-04-23', false, 'feriado', 'estadual_rj', 'Dia de São Jorge',
   'Lei estadual RJ 5.198/2008, art. 1º (constitucional: STF, ADI 4.092, 2023); também Lei municipal 5.146/2010, art. 8º, II',
   'https://alerjln1.alerj.rj.gov.br/CONTLEI.NSF/e9589b9aabd9cac8032564fe0065abb4/1baf90ca125ff96f8325740a00776600?OpenDocument'),
  ('2027-05-01', false, 'feriado', 'nacional', 'Dia do Trabalho',
   'Lei federal 662/1949, art. 1º (redação da Lei 10.607/2002)', 'https://www.planalto.gov.br/ccivil_03/leis/l0662.htm'),
  ('2027-05-27', false, 'feriado', 'estadual_rj', 'Corpus Christi',
   'Lei estadual RJ 11.002/2025 (DOERJ 23/10/2025); constitucional: STF, ADI 7.898, julgamento encerrado em 19/06/2026',
   'https://noticias.stf.jus.br/postsnoticias/stf-valida-criacao-de-feriado-de-corpus-christi-no-estado-do-rio-de-janeiro/'),
  ('2027-09-07', false, 'feriado', 'nacional', 'Independência do Brasil',
   'Lei federal 662/1949, art. 1º (redação da Lei 10.607/2002)', 'https://www.planalto.gov.br/ccivil_03/leis/l0662.htm'),
  ('2027-10-12', false, 'feriado', 'nacional', 'Nossa Senhora Aparecida',
   'Lei federal 6.802/1980, art. 1º', 'https://www.planalto.gov.br/ccivil_03/leis/l6802.htm'),
  ('2027-11-02', false, 'feriado', 'nacional', 'Finados',
   'Lei federal 662/1949, art. 1º (redação da Lei 10.607/2002)', 'https://www.planalto.gov.br/ccivil_03/leis/l0662.htm'),
  ('2027-11-15', false, 'feriado', 'nacional', 'Proclamação da República',
   'Lei federal 662/1949, art. 1º (redação da Lei 10.607/2002)', 'https://www.planalto.gov.br/ccivil_03/leis/l0662.htm'),
  ('2027-11-20', false, 'feriado', 'nacional', 'Dia Nacional de Zumbi e da Consciência Negra',
   'Lei federal 14.759/2023, art. 1º', 'https://www.planalto.gov.br/ccivil_03/_ato2023-2026/2023/lei/l14759.htm'),
  ('2027-12-25', false, 'feriado', 'nacional', 'Natal',
   'Lei federal 662/1949, art. 1º (redação da Lei 10.607/2002)', 'https://www.planalto.gov.br/ccivil_03/leis/l0662.htm')
ON CONFLICT (data) DO UPDATE
  SET util = EXCLUDED.util, natureza = EXCLUDED.natureza, abrangencia = EXCLUDED.abrangencia,
      descricao = EXCLUDED.descricao, fonte = EXCLUDED.fonte, fonte_url = EXCLUDED.fonte_url, carregado_em = now()
  WHERE (core.calendario.util, core.calendario.natureza, core.calendario.abrangencia, core.calendario.descricao,
         core.calendario.fonte, core.calendario.fonte_url)
        IS DISTINCT FROM (EXCLUDED.util, EXCLUDED.natureza, EXCLUDED.abrangencia, EXCLUDED.descricao,
                          EXCLUDED.fonte, EXCLUDED.fonte_url);

INSERT INTO core.calendario_ano (ano, fontes, observacao) VALUES
  (2027, 'Leis federais 662/1949 (red. 10.607/2002), 6.802/1980 e 14.759/2023; leis estaduais RJ 5.198/2008, 5.243/2008 e 11.002/2025; Lei municipal (Rio) 5.146/2010',
   'Conferido em 30/11/2026. Sem ponto facultativo (nenhum ato da ALERJ). Sexta-feira da Paixão fora: sem lei municipal do Rio confirmada.')
ON CONFLICT (ano) DO UPDATE SET fontes = EXCLUDED.fontes, observacao = EXCLUDED.observacao
  WHERE (core.calendario_ano.fontes, core.calendario_ano.observacao) IS DISTINCT FROM (EXCLUDED.fontes, EXCLUDED.observacao);

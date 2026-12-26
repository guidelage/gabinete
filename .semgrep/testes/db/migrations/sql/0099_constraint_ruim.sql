-- Casos que a regra gabinete-migration-constraint-sem-not-valid tem que acusar: 3 achados.
ALTER TABLE mesa.tarefa ADD CONSTRAINT tarefa_x_valido CHECK (x > 0);

ALTER TABLE mesa.tarefa
  ADD CONSTRAINT tarefa_y_fk
  FOREIGN KEY (y) REFERENCES core.usuario (id);

ALTER TABLE mesa.tarefa
  ADD CONSTRAINT tarefa_z_valido CHECK (z > 0),
  ADD CONSTRAINT tarefa_w_valido CHECK (w > 0) NOT VALID;

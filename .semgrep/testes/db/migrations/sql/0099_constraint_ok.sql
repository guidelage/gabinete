-- Autorizado: NOT VALID seguido de VALIDATE, UNIQUE (não aceita NOT VALID) e o comando citado em comentário.
ALTER TABLE mesa.tarefa ADD CONSTRAINT tarefa_x_valido CHECK (x > 0) NOT VALID;
ALTER TABLE mesa.tarefa VALIDATE CONSTRAINT tarefa_x_valido;
ALTER TABLE mesa.tarefa
  ADD CONSTRAINT tarefa_y_fk FOREIGN KEY (y) REFERENCES core.usuario (id) NOT VALID;
ALTER TABLE mesa.tarefa ADD CONSTRAINT tarefa_u UNIQUE (u);
-- ADD CONSTRAINT antigo CHECK (sem efeito)

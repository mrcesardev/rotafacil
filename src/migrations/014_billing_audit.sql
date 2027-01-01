-- Ajustes manuais da administração (isentar, estender teste, conferir com o Asaas)
-- ficam no mesmo histórico dos eventos do Asaas, com quem fez e o detalhe.
ALTER TABLE billing_events
  ADD COLUMN actor_email text,
  ADD COLUMN detail      jsonb;

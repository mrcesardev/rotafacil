-- Planos e cobrança (assinatura mensal pelo Asaas).
--
-- Cada empresa começa com 7 dias de teste grátis. Depois precisa de uma
-- assinatura ativa para lançar entregas, cadastrar entregadores e gerar rotas.
-- Ver e exportar o histórico continua liberado, e os links do entregador e do
-- cliente nunca são bloqueados.
--
-- Não guardamos CPF/CNPJ nem dados de cartão: ficam só no Asaas.

ALTER TABLE organizations
  ADD COLUMN trial_ends_at        timestamptz NOT NULL DEFAULT now() + interval '7 days',
  ADD COLUMN plan                 text CHECK (plan IN ('basico', 'pro', 'empresa')),
  ADD COLUMN subscription_status  text NOT NULL DEFAULT 'none'
                                  CHECK (subscription_status IN ('none', 'pending', 'active', 'overdue', 'canceled')),
  ADD COLUMN paid_until           date,
  ADD COLUMN asaas_customer_id    text,
  ADD COLUMN asaas_subscription_id text UNIQUE,
  ADD COLUMN billing_exempt       boolean NOT NULL DEFAULT false;

-- contas que já existiam ganham os 7 dias a partir de agora
UPDATE organizations SET trial_ends_at = now() + interval '7 days';

-- eventos recebidos do Asaas: histórico e proteção contra reentrega (mesmo id)
CREATE TABLE billing_events (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id     text NOT NULL UNIQUE,
  received_at  timestamptz NOT NULL DEFAULT now(),
  event        text NOT NULL,
  org_id       bigint REFERENCES organizations ON DELETE CASCADE,
  payment_id   text,
  status       text,
  value        numeric(12, 2),
  due_date     date
);
CREATE INDEX billing_events_org_idx ON billing_events (org_id, received_at DESC);

ALTER TABLE billing_events ENABLE ROW LEVEL SECURITY;

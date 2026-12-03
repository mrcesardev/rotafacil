-- Coleta própria para melhorar o produto (sem serviços de terceiros).
--
-- app_errors: erros do servidor e do navegador, agrupados por "impressão
--   digital" (mesma mensagem normalizada + mesmo local). Guardamos quantas
--   vezes aconteceu, a primeira e a última vez. Mensagens passam por uma
--   limpeza que tira e-mails, telefones e números longos antes de gravar.
-- usage_events: páginas abertas e funções usadas no painel. Só o nome da
--   página/ação e a conta; nada sobre os clientes finais.
-- feedback: sugestões e problemas enviados pelos usuários.
--
-- Retenção: uso 180 dias; erros 90 dias depois da última ocorrência.

CREATE TABLE app_errors (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fingerprint  text NOT NULL UNIQUE,
  source       text NOT NULL CHECK (source IN ('servidor', 'navegador')),
  message      text NOT NULL,
  stack        text,
  path         text,
  method       text,
  count        integer NOT NULL DEFAULT 1,
  first_at     timestamptz NOT NULL DEFAULT now(),
  last_at      timestamptz NOT NULL DEFAULT now(),
  last_org_id  bigint REFERENCES organizations ON DELETE SET NULL,
  user_agent   text,
  resolved_at  timestamptz
);
CREATE INDEX app_errors_last_idx ON app_errors (last_at DESC);

-- contas afetadas por cada erro (para saber se é um cliente só ou todos)
CREATE TABLE app_error_orgs (
  error_id  bigint NOT NULL REFERENCES app_errors ON DELETE CASCADE,
  org_id    bigint NOT NULL REFERENCES organizations ON DELETE CASCADE,
  PRIMARY KEY (error_id, org_id)
);

CREATE TABLE usage_events (
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at       timestamptz NOT NULL DEFAULT now(),
  org_id   bigint NOT NULL REFERENCES organizations ON DELETE CASCADE,
  user_id  bigint REFERENCES users ON DELETE SET NULL,
  kind     text NOT NULL CHECK (kind IN ('page', 'action')),
  name     text NOT NULL CHECK (length(name) <= 60)
);
CREATE INDEX usage_events_at_idx ON usage_events (at);
CREATE INDEX usage_events_org_at_idx ON usage_events (org_id, at DESC);

CREATE TABLE feedback (
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at       timestamptz NOT NULL DEFAULT now(),
  org_id   bigint NOT NULL REFERENCES organizations ON DELETE CASCADE,
  user_id  bigint REFERENCES users ON DELETE SET NULL,
  kind     text NOT NULL CHECK (kind IN ('sugestao', 'problema', 'elogio')),
  message  text NOT NULL CHECK (length(message) BETWEEN 1 AND 2000),
  page     text,
  read_at  timestamptz
);
CREATE INDEX feedback_at_idx ON feedback (at DESC);

-- mesmas regras da 003: nada exposto pela API automática do Supabase
ALTER TABLE app_errors ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_error_orgs ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE feedback ENABLE ROW LEVEL SECURITY;

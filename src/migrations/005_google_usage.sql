-- Paradas enviadas ao Google Route Optimization por mês (UTC), para não passar
-- da faixa grátis (GOOGLE_MAX_STOPS_MONTH).
CREATE TABLE IF NOT EXISTS google_usage (
  month       text PRIMARY KEY,          -- 'YYYY-MM'
  stops       integer NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- mesmo fechamento da 003: só o servidor acessa (RLS ligado, sem políticas)
ALTER TABLE google_usage ENABLE ROW LEVEL SECURITY;

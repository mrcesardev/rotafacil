-- Página pública de cadastro de clientes de cada empresa: /<slug>/cadastro
--
-- slug: endereço da empresa. Gerado do nome por trigger (nenhum INSERT precisa
-- saber disso) e editável em Configurações.
CREATE FUNCTION rf_slug_reserved(s text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT s IN ('api', 'webhooks', 'vendor', 'www', 'admin', 'rotafacil', 'suporte', 'cadastro', 'static', 'assets')
$$;

ALTER TABLE organizations ADD COLUMN slug text, ADD COLUMN signup_enabled boolean NOT NULL DEFAULT true;

CREATE FUNCTION rf_org_slug() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  base text;
  candidate text;
  n integer := 1;
BEGIN
  IF NEW.slug IS NOT NULL THEN RETURN NEW; END IF;
  base := btrim(left(btrim(regexp_replace(coalesce(rf_name_key(NEW.name), ''), '[^a-z0-9]+', '-', 'g'), '-'), 32), '-');
  IF length(base) < 3 OR rf_slug_reserved(base) THEN base := btrim('empresa-' || base, '-'); END IF;
  -- duas empresas de mesmo nome criadas ao mesmo tempo não pegam o mesmo endereço
  PERFORM pg_advisory_xact_lock(hashtext('rf_org_slug'));
  candidate := base;
  WHILE EXISTS (SELECT 1 FROM organizations WHERE slug = candidate) LOOP
    n := n + 1;
    candidate := base || '-' || n;
  END LOOP;
  NEW.slug := candidate;
  RETURN NEW;
END $$;
CREATE TRIGGER organizations_slug BEFORE INSERT OR UPDATE OF slug ON organizations
  FOR EACH ROW EXECUTE FUNCTION rf_org_slug();

-- empresas que já existem, uma por vez (cada uma enxerga o slug das anteriores)
DO $$
DECLARE o record;
BEGIN
  FOR o IN SELECT id FROM organizations ORDER BY id LOOP
    UPDATE organizations SET slug = NULL WHERE id = o.id;
  END LOOP;
END $$;

ALTER TABLE organizations
  ALTER COLUMN slug SET NOT NULL,
  ADD CONSTRAINT organizations_slug_key UNIQUE (slug),
  ADD CONSTRAINT organizations_slug_format CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) BETWEEN 3 AND 50 AND NOT rf_slug_reserved(slug));

-- quando o cliente se cadastrou sozinho e o aceite do uso dos dados (LGPD)
ALTER TABLE customers
  ADD COLUMN registered_at   timestamptz,
  ADD COLUMN consent_at      timestamptz,
  ADD COLUMN consent_version text;
CREATE INDEX customers_registered_idx ON customers (org_id, registered_at) WHERE registered_at IS NOT NULL;

-- A página é aberta: quem informa o telefone de um cliente que já existe não muda
-- o cadastro dele. O pedido espera aqui a conferência da empresa (um por cliente).
CREATE TABLE customer_signups (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id           bigint NOT NULL REFERENCES organizations ON DELETE CASCADE,
  customer_id      bigint NOT NULL UNIQUE,
  name             text NOT NULL,
  lat              double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng              double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  reference        text,
  consent_version  text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (customer_id, org_id) REFERENCES customers (id, org_id) ON DELETE CASCADE
);
CREATE INDEX customer_signups_org_idx ON customer_signups (org_id, created_at);
ALTER TABLE customer_signups ENABLE ROW LEVEL SECURITY;

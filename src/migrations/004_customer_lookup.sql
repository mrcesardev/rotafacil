-- Cliente recorrente achado pelo nome ou pelo telefone, e integridade entre empresas.
--
-- 1. name_key: nome normalizado (minúsculas, sem acento, espaços simples), para
--    "José  da Silva" e "jose da silva" serem o mesmo cliente na busca.
-- 2. O cliente de uma entrega ou de um local salvo precisa ser da mesma empresa.
--    Antes só a aplicação garantia isso; agora o banco recusa a mistura.

CREATE FUNCTION rf_name_key(t text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE RETURNS NULL ON NULL INPUT AS $$
  SELECT nullif(regexp_replace(lower(translate(btrim(t),
    'ÁÀÂÃÄÅáàâãäåÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇçÑñÝýÿ',
    'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCcNnYyy')), '\s+', ' ', 'g'), '')
$$;

ALTER TABLE customers ADD COLUMN name_key text GENERATED ALWAYS AS (rf_name_key(name)) STORED;
DROP INDEX customers_name_idx;
CREATE INDEX customers_name_key_idx ON customers (org_id, name_key) WHERE anonymized_at IS NULL;

-- chaves compostas (id, org_id): a entrega e o local só apontam para cliente da mesma empresa
ALTER TABLE customers ADD CONSTRAINT customers_id_org_key UNIQUE (id, org_id);

ALTER TABLE customer_places DROP CONSTRAINT customer_places_customer_id_fkey;
ALTER TABLE customer_places ADD CONSTRAINT customer_places_customer_org_fk
  FOREIGN KEY (customer_id, org_id) REFERENCES customers (id, org_id) ON DELETE CASCADE;

ALTER TABLE deliveries DROP CONSTRAINT deliveries_customer_id_fkey;
ALTER TABLE deliveries ADD CONSTRAINT deliveries_customer_org_fk
  FOREIGN KEY (customer_id, org_id) REFERENCES customers (id, org_id) ON DELETE RESTRICT;

-- um local salvo por cliente em ordem de uso (consulta do "último local")
DROP INDEX customer_places_customer_idx;
CREATE INDEX customer_places_customer_idx ON customer_places (customer_id, verified_at DESC NULLS LAST, last_used_at DESC);

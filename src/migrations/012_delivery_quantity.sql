-- Quantidade de entregas por destinatário e rota recalculada só com pendentes.
--
-- quantity: quantas entregas vão para o mesmo destinatário nesta parada
-- (antes era preciso lançar o cliente várias vezes). Padrão 1.
--
-- route_stops.seq pode ficar vazio: ao recalcular, as paradas já concluídas
-- (entregue / não entregue) continuam ligadas à rota, para o link do entregador
-- e os relatórios, mas saem da sequência. A rota nova numera 1..n só as pendentes.
--
-- (011 fica reservado para a migração da branch GoogleMaps.)
ALTER TABLE deliveries ADD COLUMN quantity smallint NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 99);
ALTER TABLE route_stops ALTER COLUMN seq DROP NOT NULL;

-- Pista dupla: a empresa pode permitir parar de um lado e atravessar a pé.
-- park_lat/park_lng: onde parar, quando é do lado oposto ao da entrega.
ALTER TABLE organizations ADD COLUMN cross_on_foot boolean NOT NULL DEFAULT false;
ALTER TABLE route_stops ADD COLUMN park_lat double precision, ADD COLUMN park_lng double precision,
  ADD CONSTRAINT route_stops_park_check CHECK ((park_lat IS NULL) = (park_lng IS NULL));

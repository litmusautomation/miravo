\set ON_ERROR_STOP on
BEGIN;
SELECT length(btrim(:'business_password')) > 0 AS configured \gset
\if :configured
\else
  \echo 'Supply a nonempty business_password to psql.'
  DO $$ BEGIN RAISE EXCEPTION 'Missing business_password'; END $$;
\endif
SELECT 'CREATE ROLE detroit_business LOGIN' WHERE NOT EXISTS (
  SELECT FROM pg_roles WHERE rolname = 'detroit_business'
) \gexec
ALTER ROLE detroit_business PASSWORD :'business_password';
GRANT CONNECT ON DATABASE acme TO detroit_business;
GRANT USAGE ON SCHEMA public TO detroit_business;
GRANT SELECT ON correlation_events TO detroit_business;

CREATE TABLE IF NOT EXISTS business_cursor (
  singleton boolean PRIMARY KEY CHECK (singleton),
  request_seq bigint NOT NULL DEFAULT 0,
  completion_seq bigint NOT NULL DEFAULT 0
);
INSERT INTO business_cursor(singleton) VALUES (true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS business_stock (
  material text PRIMARY KEY,
  opening bigint NOT NULL CHECK (opening > 0)
);
INSERT INTO business_stock VALUES ('4140', 100000), ('4340', 100000) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS business_orders (
  request_seq bigint UNIQUE NOT NULL,
  run_id text NOT NULL,
  order_id text PRIMARY KEY,
  lot_seq bigint NOT NULL CHECK (lot_seq > 0),
  product text NOT NULL,
  revision text NOT NULL,
  material text NOT NULL REFERENCES business_stock,
  quantity bigint NOT NULL CHECK (quantity > 0),
  planned_at timestamptz NOT NULL,
  UNIQUE(run_id, lot_seq)
);
CREATE INDEX IF NOT EXISTS business_orders_time ON business_orders(planned_at);
CREATE TABLE IF NOT EXISTS business_acceptances (
  order_id text PRIMARY KEY REFERENCES business_orders,
  accepted_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS business_requests (
  request_seq bigint PRIMARY KEY,
  run_id text NOT NULL,
  order_id text UNIQUE NOT NULL,
  product text NOT NULL,
  quantity bigint NOT NULL,
  planned_at timestamptz NOT NULL
);
INSERT INTO business_requests SELECT request_seq,run_id,order_id,product,quantity,planned_at
FROM business_orders ON CONFLICT DO NOTHING;
CREATE INDEX IF NOT EXISTS business_requests_time ON business_requests(planned_at,request_seq);
CREATE INDEX IF NOT EXISTS business_requests_run ON business_requests(run_id);
CREATE OR REPLACE VIEW business_releases AS
SELECT o.order_id, o.run_id, successor.request_seq, successor.planned_at AS released_at
FROM business_orders o CROSS JOIN LATERAL (
  SELECT request_seq, planned_at FROM business_requests
  WHERE request_seq > o.request_seq AND run_id <> o.run_id ORDER BY request_seq LIMIT 1
) successor
WHERE NOT EXISTS (SELECT FROM business_acceptances a WHERE a.order_id = o.order_id);
CREATE TABLE IF NOT EXISTS business_receipts (
  source_seq bigint UNIQUE NOT NULL,
  order_id text NOT NULL REFERENCES business_acceptances,
  serial_id text NOT NULL,
  station text NOT NULL,
  disposition text NOT NULL CHECK (disposition IN ('good','scrap')),
  occurred_at timestamptz NOT NULL,
  history jsonb NOT NULL,
  previous_state text NOT NULL,
  PRIMARY KEY (serial_id, station)
);
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'business_receipts'::regclass
                 AND conname = 'business_receipts_history_array') THEN
    UPDATE business_receipts SET history = (history #>> '{}')::jsonb
    WHERE jsonb_typeof(history) = 'string';
    ALTER TABLE business_receipts ADD CONSTRAINT business_receipts_history_array
      CHECK (jsonb_typeof(history) = 'array');
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS business_receipts_order ON business_receipts(order_id);
CREATE TABLE IF NOT EXISTS business_proposals (
  run_id text NOT NULL,
  request_id text PRIMARY KEY,
  asset text NOT NULL,
  occurred_at timestamptz NOT NULL,
  reason text NOT NULL,
  source_id bigint NOT NULL UNIQUE
);
GRANT SELECT, UPDATE ON business_cursor TO detroit_business;
GRANT SELECT ON business_stock TO detroit_business;
GRANT SELECT, INSERT ON business_requests, business_orders, business_acceptances, business_receipts,
  business_proposals TO detroit_business;

CREATE OR REPLACE VIEW ops_inventory AS
WITH reserved AS (
  SELECT material, sum(quantity)::bigint AS total FROM business_orders o
  WHERE NOT EXISTS (SELECT FROM business_releases r WHERE r.order_id = o.order_id)
  GROUP BY material
), used AS (
  SELECT material, count(*) AS consumed FROM business_orders JOIN business_receipts USING(order_id)
  WHERE station = 'cnc-op10' GROUP BY material
)
SELECT material, opening, opening - coalesce(total,0) AS available,
  coalesce(total,0) - coalesce(consumed,0) AS reserved, coalesce(consumed,0) AS consumed,
  opening - coalesce(consumed,0) AS on_hand
FROM business_stock LEFT JOIN reserved USING(material) LEFT JOIN used USING(material);
GRANT SELECT ON ops_inventory TO detroit_business;

CREATE OR REPLACE VIEW ops_orders AS
WITH totals AS (
  SELECT order_id, count(*) FILTER (WHERE station = 'cnc-op10') AS consumed,
    count(*) FILTER (WHERE station = 'robot-pack' AND disposition = 'good' AND previous_state <> 'gap') AS shipped,
    count(*) FILTER (WHERE disposition = 'scrap' AND previous_state <> 'gap') AS scrapped,
    bool_or(previous_state = 'gap') AS gap
  FROM business_receipts GROUP BY order_id
)
SELECT run_id, order_id, lot_seq, product, revision, material, quantity, planned_at, accepted_at,
  CASE WHEN gap THEN 'gap'
       WHEN shipped + scrapped = quantity AND consumed = quantity THEN 'complete'
       WHEN run_id <> (SELECT run_id FROM business_requests ORDER BY request_seq DESC LIMIT 1) THEN 'interrupted'
       WHEN accepted_at IS NULL THEN 'reserved' ELSE 'accepted' END AS status,
  coalesce(consumed,0) AS consumed, coalesce(shipped,0) AS shipped, coalesce(scrapped,0) AS scrapped
FROM business_orders LEFT JOIN business_acceptances USING(order_id) LEFT JOIN totals USING(order_id);

CREATE OR REPLACE VIEW ops_parts AS
SELECT run_id, order_id, serial_id, station, disposition, occurred_at, history
FROM business_receipts JOIN business_orders USING(order_id);
CREATE OR REPLACE VIEW ops_service AS
SELECT run_id, request_id, asset, 'proposed'::text AS status, occurred_at, reason FROM business_proposals;

CREATE OR REPLACE VIEW ops_business_audit AS
SELECT order_id || ':reserve' AS action_id, run_id, planned_at AS occurred_at,
  'request:' || request_seq AS cause, 'requested' AS previous_state, 'reserved' AS state
FROM business_orders
UNION ALL SELECT order_id || ':release', run_id, released_at, 'request:' || request_seq, 'reserved', 'released'
FROM business_releases
UNION ALL SELECT order_id || ':accept', run_id, accepted_at, order_id, 'reserved', 'accepted'
FROM business_acceptances JOIN business_orders USING(order_id)
UNION ALL SELECT serial_id || ':' || station, run_id, occurred_at, 'completion:' || source_seq,
  previous_state, CASE WHEN previous_state = 'gap' THEN 'unresolved' WHEN disposition = 'scrap' THEN 'scrapped'
  WHEN station = 'robot-pack' THEN 'shipped' ELSE station END
FROM business_receipts JOIN business_orders USING(order_id)
UNION ALL SELECT request_id, run_id, occurred_at, 'correlation:' || source_id, 'observed', 'proposed'
FROM business_proposals;
GRANT SELECT ON ops_orders, ops_parts, ops_service, ops_business_audit, ops_inventory TO acme_reader;
COMMIT;

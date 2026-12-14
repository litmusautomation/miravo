-- AcmePrecision Detroit: plant event store.
--
-- Litmus Edge Analytics detects the events; the Litmus Edge Integration
-- PostgreSQL connector appends one row per event transition. Rows are never
-- updated: an event is open from its 'open' row until a 'closed' row with the
-- same event_id arrives. Times are Unix epoch milliseconds, as published.

\set ON_ERROR_STOP on
\getenv writer_password PLANT_EVENTS_PASSWORD
\getenv reader_password POSTGRES_READER_PASSWORD

BEGIN;
CREATE ROLE acme LOGIN PASSWORD :'writer_password';
CREATE ROLE acme_reader LOGIN PASSWORD :'reader_password';
REVOKE ALL ON DATABASE postgres, template1, acme FROM PUBLIC;
GRANT CONNECT ON DATABASE acme TO acme, acme_reader;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO acme, acme_reader;

CREATE TABLE downtime_events (
    id          BIGSERIAL PRIMARY KEY,
    inserted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    event_id    TEXT NOT NULL,
    status      TEXT NOT NULL CHECK (status IN ('open', 'closed')),
    site        TEXT NOT NULL,
    area        TEXT NOT NULL,
    line        TEXT NOT NULL,
    station     TEXT NOT NULL,
    category    TEXT NOT NULL,
    reason      TEXT NOT NULL,
    started_ms  BIGINT NOT NULL,
    ended_ms    BIGINT,
    duration_s  DOUBLE PRECISION
);
CREATE INDEX downtime_events_event_id ON downtime_events (event_id);
CREATE INDEX downtime_events_started ON downtime_events (started_ms);

CREATE TABLE correlation_events (
    id               BIGSERIAL PRIMARY KEY,
    inserted_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    event_id         TEXT NOT NULL,
    status           TEXT NOT NULL CHECK (status IN ('open', 'closed')),
    site             TEXT NOT NULL,
    root_asset       TEXT NOT NULL,
    root_signal      TEXT NOT NULL,
    root_value       DOUBLE PRECISION NOT NULL,
    affected_assets  TEXT NOT NULL,
    summary          TEXT NOT NULL,
    started_ms       BIGINT NOT NULL,
    ended_ms         BIGINT,
    duration_s       DOUBLE PRECISION,
    lost_parts       INTEGER
);
CREATE INDEX correlation_events_event_id ON correlation_events (event_id);

-- One row per event: its latest transition, with start/end as timestamps.
CREATE VIEW downtime AS
SELECT DISTINCT ON (event_id)
    event_id, status, site, area, line, station, category, reason,
    to_timestamp(started_ms / 1000.0) AS started_at,
    to_timestamp(ended_ms / 1000.0)   AS ended_at,
    COALESCE(duration_s, EXTRACT(EPOCH FROM NOW()) - started_ms / 1000.0) AS duration_s
FROM downtime_events
ORDER BY event_id, id DESC;

CREATE VIEW correlations AS
SELECT DISTINCT ON (event_id)
    event_id, status, site, root_asset, root_signal, root_value, affected_assets, summary,
    to_timestamp(started_ms / 1000.0) AS started_at,
    to_timestamp(ended_ms / 1000.0)   AS ended_at,
    COALESCE(duration_s, EXTRACT(EPOCH FROM NOW()) - started_ms / 1000.0) AS duration_s,
    lost_parts
FROM correlation_events
ORDER BY event_id, id DESC;

GRANT SELECT, INSERT ON downtime_events, correlation_events TO acme;
GRANT USAGE ON SEQUENCE downtime_events_id_seq, correlation_events_id_seq TO acme;
GRANT SELECT ON downtime, correlations TO acme_reader;
COMMIT;

-- Run with owner psql -X -f operations.test.sql on a disposable installation.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL lock_timeout = '2s';
TRUNCATE downtime_events, correlation_events RESTART IDENTITY;

INSERT INTO downtime_events
    (site, area, line, station, category, reason, event_id, status, started_ms, ended_ms)
SELECT 'Detroit', 'Production', 'Line-1', 'press', 'down_unplanned', 'air', 'repeat',
       status, 1704067200000 + start_s * 1000, 1704067200000 + end_s * 1000
FROM (VALUES ('closed', 5, 35), ('open', 5, NULL), ('closed', 5, 35), ('open', 5, NULL),
             ('open', 40, NULL), ('closed', 40, 50)) t(status, start_s, end_s);

INSERT INTO correlation_events
    (site, root_asset, root_signal, event_id, status, started_ms, ended_ms,
     root_value, affected_assets, summary, lost_parts)
VALUES ('Detroit', 'compressor', 'header_pressure', 'air', 'closed', 1704067205000,
        1704067235000, 4.2, 'press, robot', 'recovered', 1),
       ('Detroit', 'compressor', 'header_pressure', 'air', 'open', 1704067205000,
        NULL, 5.9, 'press', 'suspected', NULL);

SET LOCAL ROLE acme_reader;
DO $$
BEGIN
    IF (SELECT array_agg(duration_s ORDER BY started_at) FROM downtime WHERE status = 'closed')
       IS DISTINCT FROM ARRAY[30, 10]::double precision[] THEN
        RAISE EXCEPTION 'Late opens, duplicates or recurrences changed legacy downtime';
    END IF;
    IF (SELECT summary FROM correlations WHERE status = 'closed') IS DISTINCT FROM 'recovered' THEN
        RAISE EXCEPTION 'Late open resurrected a closed correlation';
    END IF;
END $$;
RESET ROLE;

TRUNCATE business_orders, business_requests CASCADE;
INSERT INTO business_orders
    (request_seq, run_id, order_id, lot_seq, product, revision, material, quantity, planned_at)
SELECT row_number() OVER (ORDER BY offset_s, run_id), run_id, run_id || '-' || n, n,
       'DET-A', 'A1', '4140', 5, '2024-01-01'::timestamptz + offset_s * interval '1 second'
FROM (VALUES ('one', 1, 0), ('one', 2, 20), ('two', 1, 60), ('tie-a', 1, 120),
             ('tie-b', 1, 120)) t(run_id, n, offset_s);

INSERT INTO downtime_events
    (site, area, line, station, category, reason, event_id, status, started_ms, ended_ms)
SELECT site, 'Production', 'Line-1', 'robot', category, 'air', event_id,
       CASE WHEN end_s IS NULL THEN 'open' ELSE 'closed' END,
       1704067200000 + start_s * 1000, 1704067200000 + end_s * 1000
FROM (VALUES ('Detroit', 'down_unplanned', 'overlap', 15, 37),
             ('Detroit', 'down_planned', 'setup', 35, 44),
             ('Other', 'down_unplanned', 'repeat', 5, 55),
             ('Detroit', 'down_unplanned', 'missing', 52, NULL),
             ('Detroit', 'down_unplanned', 'restart', 54, 75),
             ('Detroit', 'down_unplanned', 'repeat', 60, 65),
             ('Detroit', 'down_unplanned', 'conflict', 70, 73),
             ('Detroit', 'down_unplanned', 'conflict', 70, 77),
             ('Other', 'down_unplanned', 'conflict', 70, 81),
             ('Other', 'down_unplanned', 'conflict', 70, 85),
             ('Detroit', 'down_unplanned', 'ambiguous', 121, 125))
    t(site, category, event_id, start_s, end_s);

INSERT INTO correlation_events
    (site, root_asset, root_signal, event_id, status, started_ms, ended_ms,
     root_value, affected_assets, summary, lost_parts)
SELECT site, 'compressor', 'header_pressure', event_id, status, started_ms, ended_ms,
       4.1, station, 'reported recovery', 2
FROM downtime_events WHERE event_id IN ('restart', 'conflict');

SET LOCAL ROLE acme_reader;
DO $$
DECLARE
    t timestamptz := '2024-01-01 00:00:00+00';
    a timestamptz := t + interval '10 seconds';
    b timestamptz := t + interval '35 seconds';
    restart timestamptz := t + interval '60 seconds';
BEGIN
    IF (SELECT duration_s FROM ops_line_loss('one', a, b - interval '5 seconds'))
       IS DISTINCT FROM 20 THEN
        RAISE EXCEPTION 'Stop crossing both bounds must cover exactly 20 seconds';
    END IF;
    IF (SELECT duration_s FROM ops_line_loss('one', a, restart)) IS DISTINCT FROM 37 THEN
        RAISE EXCEPTION 'Expected [10,37) union [40,50) without planned, foreign or unsupported loss';
    END IF;
    IF (SELECT count(*) FROM ops_downtime('one', b, t + interval '40 seconds')) <> 2 THEN
        RAISE EXCEPTION 'Stop ending at start or starting at end leaked into range';
    END IF;
    IF (SELECT count(*) FROM (VALUES (b), (b - interval '1 second')) cutoff(at_time)
        CROSS JOIN LATERAL ops_incidents('one', a, cutoff.at_time) i
        WHERE i.status = 'open' AND i.ended_at IS NULL AND i.root_value = 5.9
          AND i.affected_assets = 'press' AND i.summary = 'suspected'
          AND i.estimated_lost_parts IS NULL AND i.duration_s IS NULL
          AND i.uncertainty = 'correlation only; unconfirmed duration') <> 2 THEN
        RAISE EXCEPTION 'Close at or beyond the exclusive end leaked final evidence or duration';
    END IF;
    IF NOT EXISTS (SELECT FROM ops_incidents('one', t, restart) WHERE status = 'closed'
                   AND root_value = 4.2 AND estimated_lost_parts = 1 AND duration_s = 30
                   AND uncertainty = 'correlation only')
       OR EXISTS (SELECT FROM ops_incidents('one', a, restart) WHERE estimated_lost_parts IS NOT NULL) THEN
        RAISE EXCEPTION 'Whole-incident estimate missing or attributed to partial range';
    END IF;
    IF (SELECT count(*) FROM ops_downtime('one', t + interval '51 seconds', restart + interval '1 minute')
        WHERE status = 'unknown' AND duration_s IS NULL AND uncertainty = 'interrupted run') <> 2
       OR (SELECT duration_s FROM ops_line_loss('two', t, restart + interval '1 minute')) IS DISTINCT FROM 5 THEN
        RAISE EXCEPTION 'Missing, conflicting or cross-run closure counted as a stop';
    END IF;
    IF EXISTS (SELECT FROM ops_line_loss('one', t + interval '51 seconds', restart))
       OR EXISTS (SELECT FROM ops_downtime('two', t, restart))
       OR EXISTS (SELECT FROM ops_downtime('tie-a', t, t + interval '1 hour'))
       OR EXISTS (SELECT FROM ops_downtime('one', a, a)) THEN
        RAISE EXCEPTION 'Unsupported or empty range returned evidence';
    END IF;
    IF NOT EXISTS (SELECT FROM ops_downtime('two', t + interval '74 seconds', t + interval '76 seconds')
                   WHERE event_id = 'conflict' AND status = 'unknown' AND duration_s IS NULL
                     AND station = 'robot' AND category = 'down_unplanned')
       OR NOT EXISTS (SELECT FROM ops_incidents('two', t + interval '74 seconds', t + interval '76 seconds')
                      WHERE event_id = 'conflict' AND status = 'unknown' AND duration_s IS NULL
                        AND root_asset = 'compressor' AND affected_assets = 'robot'
                        AND ended_at IS NULL AND estimated_lost_parts IS NULL) THEN
        RAISE EXCEPTION 'Disputed overlap must remain visible without a measured duration or estimate';
    END IF;
    IF EXISTS (SELECT FROM ops_downtime('two', t + interval '80 seconds', t + interval '90 seconds'))
       OR EXISTS (SELECT FROM ops_incidents('two', t + interval '77 seconds', t + interval '90 seconds')) THEN
        RAISE EXCEPTION 'Disputed event survived its latest plausible close';
    END IF;
    IF (SELECT count(*) FROM (
            SELECT site, ended_at FROM downtime WHERE event_id = 'conflict' AND duration_s IS NULL
            UNION ALL
            SELECT site, ended_at FROM correlations WHERE event_id = 'conflict'
                AND duration_s IS NULL AND lost_parts IS NULL
        ) legacy WHERE ended_at = t + CASE site WHEN 'Detroit' THEN interval '77 seconds'
                                                WHEN 'Other' THEN interval '85 seconds' END) <> 4 THEN
        RAISE EXCEPTION 'Legacy projections must bound disputed closes independently per site';
    END IF;
    IF NOT EXISTS (SELECT FROM ops_downtime('one', t + interval '55 seconds', t + interval '59 seconds')
                   WHERE event_id = 'restart' AND status = 'unknown' AND duration_s IS NULL)
       OR EXISTS (SELECT FROM ops_incidents('one', t + interval '55 seconds', t + interval '59 seconds')
                  WHERE event_id = 'restart') THEN
        RAISE EXCEPTION 'Cross-run close without an open cannot establish pre-restart state';
    END IF;
    IF has_table_privilege('acme_reader', 'downtime_events', 'SELECT')
       OR has_table_privilege('acme_reader', 'correlation_events', 'SELECT')
       OR has_table_privilege('acme_reader', 'ops_occurrences', 'SELECT')
       OR has_table_privilege('acme_reader', 'ops_runs', 'INSERT,UPDATE,DELETE')
       OR has_function_privilege('acme', 'ops_incidents(text,timestamptz,timestamptz)', 'EXECUTE')
       OR has_function_privilege('detroit_business', 'ops_downtime(text,timestamptz,timestamptz)', 'EXECUTE') THEN
        RAISE EXCEPTION 'Projection permissions exceeded';
    END IF;
END $$;
RESET ROLE;

CREATE TEMP TABLE prior_incident AS
SELECT * FROM ops_incidents('one', '2024-01-01 00:00:00+00', '2024-01-01 00:00:37+00')
WHERE event_id = 'air';

INSERT INTO downtime_events
    (site, area, line, station, category, reason, event_id, status, started_ms, ended_ms)
VALUES ('Detroit', 'Production', 'Line-1', 'press', 'down_unplanned', 'air', 'repeat',
        'closed', 1704067205000, 1704067237000),
       ('Detroit', 'Production', 'Line-1', 'robot', 'down_unplanned', 'air', 'at-anchor',
        'closed', 1704067254000, 1704067260000);
INSERT INTO correlation_events
    (site, root_asset, root_signal, event_id, status, started_ms, ended_ms,
     root_value, affected_assets, summary, lost_parts)
VALUES ('Detroit', 'compressor', 'header_pressure', 'air', 'closed', 1704067205000,
        1704067237000, 4.1, 'press, robot', 'later recovery', 2),
       ('Detroit', 'compressor', 'header_pressure', 'at-anchor', 'closed', 1704067254000,
        1704067260000, 4.1, 'robot', 'recovery at restart', 1);

SET LOCAL ROLE acme_reader;
DO $$
DECLARE
    t timestamptz := '2024-01-01 00:00:00+00';
    cutoff timestamptz;
    a timestamptz := t + interval '51 seconds';
    b timestamptz := t + interval '60 seconds';
BEGIN
    IF NOT EXISTS (SELECT FROM ops_incidents('one', t, t + interval '37 seconds')
                   WHERE event_id = 'air' AND status = 'closed' AND duration_s = 30
                     AND root_value = 4.2 AND estimated_lost_parts = 1
                     AND uncertainty = 'correlation only') THEN
        RAISE EXCEPTION 'A future conflicting close suppressed a confirmed recovery';
    END IF;
    IF NOT EXISTS (SELECT FROM ops_incidents('one', t, t + interval '37.000001 seconds')
                   WHERE event_id = 'air' AND status = 'unknown' AND duration_s IS NULL
                     AND estimated_lost_parts IS NULL) THEN
        RAISE EXCEPTION 'A visible conflicting close must invalidate duration';
    END IF;
    FOREACH cutoff IN ARRAY ARRAY[t + interval '30 seconds', t + interval '35 seconds'] LOOP
        IF NOT EXISTS (SELECT FROM ops_downtime('one', t + interval '10 seconds', cutoff)
                       WHERE event_id = 'repeat' AND status = 'open' AND station = 'press'
                         AND ended_at IS NULL AND duration_s IS NULL)
           OR NOT EXISTS (SELECT FROM ops_incidents('one', t + interval '10 seconds', cutoff)
                          WHERE event_id = 'air' AND status = 'open' AND root_value = 5.9
                            AND ended_at IS NULL AND duration_s IS NULL AND estimated_lost_parts IS NULL) THEN
            RAISE EXCEPTION 'Future conflicting closes changed open evidence at %', cutoff;
        END IF;
    END LOOP;
    IF NOT EXISTS (SELECT FROM ops_downtime('one', a, b) WHERE event_id = 'at-anchor'
                   AND status = 'unknown' AND duration_s IS NULL AND clipped_end IS NULL)
       OR EXISTS (SELECT FROM ops_incidents('one', a, b) WHERE event_id = 'at-anchor')
       OR EXISTS (SELECT FROM ops_line_loss('one', a, b)) THEN
        RAISE EXCEPTION 'Close at next run anchor confirmed loss in the previous run';
    END IF;
END $$;
RESET ROLE;

INSERT INTO correlation_events
    (site, root_asset, root_signal, event_id, status, started_ms, root_value, affected_assets, summary)
SELECT site, 'compressor', 'header_pressure', event_id, 'open', started_ms, 4.1, station, 'suspected'
FROM downtime_events WHERE event_id IN ('missing', 'at-anchor', 'restart');
SET LOCAL ROLE acme_reader;
DO $$
DECLARE
    a timestamptz := '2024-01-01 00:00:51+00';
    restart timestamptz := '2024-01-01 00:01:00+00';
    cutoff timestamptz;
BEGIN
    FOREACH cutoff IN ARRAY ARRAY[restart, restart + interval '1 second'] LOOP
        IF (SELECT count(*) FROM ops_incidents('one', a, cutoff)
            WHERE status = 'unknown' AND ended_at IS NULL AND duration_s IS NULL
              AND summary = 'suspected' AND uncertainty = 'correlation only; interrupted run') <> 3
           OR NOT EXISTS (SELECT FROM ops_downtime('one', a, cutoff) WHERE event_id = 'missing'
                          AND status = 'unknown' AND uncertainty = 'interrupted run') THEN
            RAISE EXCEPTION 'Missing, boundary or cross-run close left an open event at %', cutoff;
        END IF;
    END LOOP;
END $$;
RESET ROLE;

INSERT INTO business_requests (request_seq, run_id, order_id, product, quantity, planned_at)
VALUES (1, 'one', 'one-1', 'DET-A', 5, '2024-01-01 00:00:00+00'),
       (4, 'unfunded', 'unfunded-1', 'DET-A', 5, '2024-01-01 00:01:40+00');
INSERT INTO correlation_events
    (site, root_asset, root_signal, event_id, status, started_ms, ended_ms,
     root_value, affected_assets, summary)
VALUES ('Detroit', 'compressor', 'header_pressure', 'during-shortage', 'closed',
        1704067300000, 1704067310000, 4.1, 'robot', 'recovery');
SET LOCAL ROLE acme_reader;
DO $$
DECLARE
    t timestamptz := '2024-01-01 00:00:00+00';
    finish timestamptz := t + interval '3 minutes';
BEGIN
    IF (SELECT ended_at FROM ops_runs WHERE run_id = 'one') IS DISTINCT FROM t + interval '60 seconds'
       OR (SELECT ended_at FROM ops_runs WHERE run_id = 'two') IS DISTINCT FROM t + interval '100 seconds'
       OR (SELECT ended_at FROM ops_runs WHERE run_id = 'unfunded') IS DISTINCT FROM t + interval '120 seconds' THEN
        RAISE EXCEPTION 'Request and legacy anchors must delimit one interval per run';
    END IF;
    IF EXISTS (SELECT FROM ops_incidents('two', t, finish) WHERE event_id = 'during-shortage')
       OR (SELECT count(*) FROM ops_incidents('unfunded', t, finish)
           WHERE event_id = 'during-shortage' AND duration_s = 10) <> 1 THEN
        RAISE EXCEPTION 'Incident at an unfunded request boundary must belong only to its run';
    END IF;
END $$;
RESET ROLE;
INSERT INTO downtime_events
    (site, area, line, station, category, reason, event_id, status, started_ms, ended_ms)
VALUES ('Detroit', 'Production', 'Line-1', 'press', 'down_unplanned', 'air', 'blind',
        'open', 1704067280000, NULL),
       ('Detroit', 'Production', 'Line-1', 'press', 'down_unplanned', 'unobserved:air', 'blind',
        'closed', 1704067280000, 1704067290000);
INSERT INTO correlation_events
    (site, root_asset, root_signal, event_id, status, started_ms, ended_ms,
     root_value, affected_assets, summary, lost_parts)
VALUES ('Detroit', 'compressor', 'header_pressure', 'blind', 'open', 1704067280000,
        NULL, 4.1, 'press', 'suspected', NULL),
       ('Detroit', 'compressor', 'header_pressure', 'blind', 'closed', 1704067280000,
        1704067290000, 6.2, 'press', 'unobserved:recovered', 3);
SET LOCAL ROLE acme_reader;
DO $$
DECLARE
    a timestamptz := '2024-01-01 00:01:20+00';
    b timestamptz := '2024-01-01 00:01:31+00';
BEGIN
    IF NOT EXISTS (SELECT FROM downtime WHERE event_id = 'blind' AND duration_s IS NULL
                   AND ended_at = b - interval '1 second')
       OR NOT EXISTS (SELECT FROM ops_downtime('two', a, b) WHERE event_id = 'blind'
                      AND status = 'unknown' AND duration_s IS NULL AND clipped_end IS NULL)
       OR EXISTS (SELECT FROM ops_line_loss('two', a, b)) THEN
        RAISE EXCEPTION 'Elapsed time across an observation gap is not confirmed downtime';
    END IF;
    IF NOT EXISTS (SELECT FROM correlations WHERE event_id = 'blind' AND duration_s IS NULL
                   AND ended_at = b - interval '1 second' AND lost_parts IS NULL)
       OR NOT EXISTS (SELECT FROM ops_incidents('two', a, b) WHERE event_id = 'blind'
                      AND status = 'unknown' AND ended_at = b - interval '1 second'
                      AND summary = 'unobserved:recovered' AND duration_s IS NULL
                      AND estimated_lost_parts IS NULL)
       OR NOT EXISTS (SELECT FROM ops_incidents('two', a, b - interval '1 second')
                      WHERE event_id = 'blind' AND status = 'open' AND ended_at IS NULL
                      AND summary = 'suspected' AND duration_s IS NULL
                      AND uncertainty = 'correlation only; unconfirmed duration') THEN
        RAISE EXCEPTION 'Interrupted incident must retain observed recovery but not infer loss';
    END IF;
END $$;
RESET ROLE;
DO $$
BEGIN
    IF EXISTS (TABLE prior_incident EXCEPT SELECT * FROM ops_incidents(
        'one', '2024-01-01 00:00:00+00', '2024-01-01 00:00:37+00')) THEN
        RAISE EXCEPTION 'Future close altered a historical incident';
    END IF;
END $$;

INSERT INTO correlation_events
    (site, root_asset, root_signal, event_id, status, started_ms, ended_ms,
     root_value, affected_assets, summary, lost_parts)
SELECT 'Detroit', asset, signal, event, state, 1704067200000, 1704067200000 + finish,
       5.8, 'press', 'pressure', 2
FROM (VALUES
    ('asset', 'open', 'pump', 'pressure', NULL),
    ('signal', 'open', 'compressor', 'flow', NULL),
    ('opens', 'open', 'compressor', 'pressure', NULL),
    ('opens', 'open', 'pump', 'pressure', NULL),
    ('closes', 'open', 'compressor', 'pressure', NULL),
    ('closes', 'closed', 'compressor', 'flow', 4000),
    ('replay', 'open', 'compressor', 'pressure', NULL),
    ('replay', 'open', 'compressor', 'pressure', NULL),
    ('replay', 'closed', 'compressor', 'pressure', 4000),
    ('replay', 'closed', 'pump', 'flow', 7000)
) t(event, state, asset, signal, finish);
INSERT INTO correlation_events
    (site, root_asset, root_signal, event_id, status, started_ms, ended_ms,
     root_value, affected_assets, summary, lost_parts)
SELECT 'Detroit', 'compressor', 'pressure', event, 'closed', 1704067200000, 1704067204000,
       5.8, 'press', 'pressure', 2
FROM unnest(ARRAY['asset','signal','opens','closes','replay']) AS event;
SET LOCAL ROLE acme_reader;
DO $$
DECLARE
    a timestamptz := '2024-01-01 00:00:00+00';
    b timestamptz := a + interval '5 seconds';
BEGIN
    IF (SELECT count(*) FROM ops_incidents('one', a, b)
        WHERE event_id IN ('asset','signal','opens','closes') AND status = 'unknown'
          AND duration_s IS NULL AND estimated_lost_parts IS NULL
          AND uncertainty <> 'correlation only') <> 4
       OR EXISTS (SELECT FROM correlations WHERE event_id IN ('asset','signal','opens','closes')
                  AND (duration_s IS NOT NULL OR lost_parts IS NOT NULL)) THEN
        RAISE EXCEPTION 'Mismatched roots confirmed an incident';
    END IF;
    IF (SELECT count(*) FROM ops_incidents('one', a, b) WHERE event_id = 'replay'
        AND status = 'closed' AND duration_s = 4 AND estimated_lost_parts = 2
        AND uncertainty = 'correlation only') <> 1 THEN
        RAISE EXCEPTION 'Identical replays or a future root change invalidated a confirmed incident';
    END IF;
END $$;
RESET ROLE;

INSERT INTO downtime_events
    (site, area, line, station, category, reason, event_id, status, started_ms, ended_ms)
VALUES ('Detroit', 'Production', 'Line-1', 'press', 'down_planned', 'unobserved:changeover',
        'setup-gap', 'closed', 1704067200000, 1704067230000);
SET LOCAL ROLE acme_reader;
DO $$
DECLARE
    a timestamptz := '2024-01-01 00:00:00+00';
    b timestamptz := a + interval '30 seconds';
BEGIN
    IF EXISTS (SELECT FROM ops_incidents('unfunded', a, a + interval '110 seconds')
               WHERE event_id = 'during-shortage') THEN
        RAISE EXCEPTION 'Close-only incident appeared at its exclusive cutoff';
    END IF;
    IF NOT EXISTS (SELECT FROM ops_incidents('two', a, b + interval '50 seconds')
                   WHERE event_id = 'conflict' AND status = 'unknown' AND root_asset = 'compressor'
                     AND root_signal = 'header_pressure' AND root_value = 4.1 AND affected_assets = 'robot'
                     AND summary = 'reported recovery' AND ended_at IS NULL AND duration_s IS NULL
                     AND estimated_lost_parts IS NULL) THEN
        RAISE EXCEPTION 'Disputed closes lost their observed incident evidence';
    END IF;
    IF NOT EXISTS (SELECT FROM ops_downtime('one', a, b) WHERE event_id = 'setup-gap'
                   AND area = 'Production' AND line = 'Line-1' AND station = 'press'
                   AND category = 'down_planned' AND reason IS NULL AND status = 'unknown'
                   AND ended_at IS NULL AND clipped_end IS NULL AND duration_s IS NULL) THEN
        RAISE EXCEPTION 'Blind planned stop lost its classification or exposed future recovery';
    END IF;
END $$;
RESET ROLE;

INSERT INTO correlation_events
    (site, root_asset, root_signal, event_id, status, started_ms, ended_ms,
     root_value, affected_assets, summary, inserted_at)
SELECT 'Detroit', 'pump', 'flow', event, 'closed', 1704067200000, finish,
       99, 'robot', 'unsupported', '2024-01-01 00:00:20+00'
FROM (VALUES ('untimed', NULL::bigint), ('backwards', 1704067199999),
             ('overflow', 253402300800000), ('observed', NULL), ('ongoing', NULL)) t(event, finish);
INSERT INTO correlation_events
    (site, root_asset, root_signal, event_id, status, started_ms, ended_ms,
     root_value, affected_assets, summary, inserted_at)
VALUES ('Detroit', 'compressor', 'pressure', 'observed', 'closed', 1704067200000,
        1704067210000, 5.8, 'press', 'recovered', '2024-01-01 00:00:11+00'),
       ('Detroit', 'compressor', 'pressure', 'ongoing', 'open', 1704067200000,
        NULL, 4.2, 'press', 'suspected', '2024-01-01 00:00:01+00');
SET LOCAL ROLE acme_reader;
DO $$
DECLARE
    a timestamptz := '2024-01-01 00:00:00+00';
    receipt timestamptz := a + interval '20 seconds';
    later timestamptz := receipt + interval '1 microsecond';
BEGIN
    IF EXISTS (SELECT FROM (VALUES (receipt), (later)) cutoff(at_time)
               CROSS JOIN LATERAL ops_incidents('one', a, cutoff.at_time) i
               WHERE event_id IN ('untimed', 'backwards', 'overflow')) THEN
        RAISE EXCEPTION 'Receipt alone exposed a close without a valid observation time';
    END IF;
    IF NOT EXISTS (SELECT FROM ops_incidents('one', a, receipt)
                   WHERE event_id = 'observed' AND status = 'closed' AND duration_s = 10)
       OR NOT EXISTS (SELECT FROM ops_incidents('one', a, receipt)
                      WHERE event_id = 'ongoing' AND status = 'open' AND summary = 'suspected') THEN
        RAISE EXCEPTION 'An untimed close changed evidence before its receipt';
    END IF;
    IF (SELECT count(*) FROM ops_incidents('one', a, later)
        WHERE event_id IN ('observed', 'ongoing') AND status = 'unknown'
          AND root_asset = 'compressor' AND affected_assets = 'press'
          AND ended_at IS NULL AND duration_s IS NULL AND estimated_lost_parts IS NULL) <> 2 THEN
        RAISE EXCEPTION 'An untimed close must dispute recovery without replacing observed metadata';
    END IF;
END $$;
ROLLBACK;

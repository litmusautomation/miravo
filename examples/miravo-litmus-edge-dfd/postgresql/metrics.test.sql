-- Run as owner with psql -X -f metrics.test.sql on a disposable installation.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL TIME ZONE 'Asia/Tokyo';
SET LOCAL lock_timeout = '2s';
TRUNCATE business_requests, business_orders, downtime_events, correlation_events,
         history_energy, history_line1_oee, history_asset_health CASCADE;
ALTER TABLE history_energy DISABLE TRIGGER expire;
ALTER TABLE history_line1_oee DISABLE TRIGGER expire;
ALTER TABLE history_asset_health DISABLE TRIGGER expire;
UPDATE business_cursor SET receipts_through = '2025-01-07 11:05Z';

INSERT INTO business_orders
    (request_seq, run_id, order_id, lot_seq, product, revision, material, quantity, planned_at)
VALUES (1, 'first', 'lot', 1, 'DET-A', 'A1', '4140', 10, '2024-03-09 11:00Z'),
       (2, 'first', 'reserved', 2, 'DET-A', 'A1', '4140', 20, '2024-03-09 11:01Z'),
       (3, 'next', 'second', 1, 'DET-B', 'B1', '4340', 30, '2024-11-03 11:00Z');
INSERT INTO business_acceptances VALUES ('lot', '2024-03-09 11:00Z'), ('second', '2024-11-03 11:00Z');
INSERT INTO business_receipts
    (source_seq, order_id, serial_id, station, disposition, occurred_at, history, previous_state)
SELECT n, 'lot', serial, station, outcome, '2024-03-09 11:00Z'::timestamptz + s * interval '1 second',
       '[]'::jsonb, prior
FROM (VALUES (1, 'A', 'cnc-op10', 'good', 10, 'reserved'),
             (2, 'B', 'cnc-op10', 'scrap', 50, 'reserved'),
             (3, 'A', 'robot-pack', 'good', 100, 'conveyor-inspect'),
             (4, 'C', 'robot-pack', 'good', 120, 'gap')) f(n, serial, station, outcome, s, prior);

INSERT INTO downtime_events
    (site, area, line, station, category, reason, event_id, status, started_ms, ended_ms)
SELECT 'Detroit', 'Production', 'Line-1', station, 'down_unplanned', 'air', id, 'closed',
       1000 * extract(epoch FROM '2024-03-09 11:00Z'::timestamptz) + a * 1000,
       1000 * extract(epoch FROM '2024-03-09 11:00Z'::timestamptz) + b * 1000
FROM (VALUES ('press-op40', 'a', 10, 25), ('robot-pack', 'b', 20, 40),
             ('robot-pack', 'break', 14390, 15310)) d(station, id, a, b);

INSERT INTO downtime_events
    (site, area, line, station, category, reason, event_id, status, started_ms, ended_ms)
SELECT 'Detroit', 'Production', 'Line-1', 'press-op40', 'down_unplanned', 'unobserved:air',
       'gap', 'closed', 1000 * extract(epoch FROM ts), 1000 * extract(epoch FROM ts + interval '10 minutes')
FROM (SELECT '2024-03-09 20:00Z'::timestamptz AS ts) gap;

INSERT INTO history_line1_oee (observed_ms, line_availability, good_parts, scrap_parts, window_min)
SELECT 1000 * extract(epoch FROM '2024-03-09 11:00Z'::timestamptz) + s * 1000,
       CASE WHEN s >= 65 THEN round(1 - 30.0/s, 4)::text END, '200', '80', round(s/60.0,1)::text
FROM unnest(ARRAY[15, 30, 65, 90, 105, 180, 210]) s;
INSERT INTO history_line1_oee (observed_ms, line_availability)
SELECT 1000 * extract(epoch FROM ts) + s * 1000, '1'
FROM (VALUES ('2024-03-09 18:59Z'::timestamptz), ('2024-03-10 10:00Z'::timestamptz)) shifts(ts)
CROSS JOIN unnest(ARRAY[0, 30]) s;
INSERT INTO history_line1_oee (observed_ms, line_availability)
SELECT 1000 * extract(epoch FROM '2024-11-03 11:00Z'::timestamptz) + s * 1000, '1'
FROM unnest(ARRAY[76, 91, 106]) s;
INSERT INTO history_asset_health (observed_ms, health_pump_coolant, worst_asset)
VALUES (1000 * extract(epoch FROM '2024-03-09 11:01:20Z'::timestamptz), '86', 'pump-coolant');
INSERT INTO history_energy (observed_ms, kwh_plant, kw_plant, kw_vfd_001, kw_press_op40,
                            kw_cnc_op10, kw_cnc_op20, kw_robot_transfer, kw_robot_pack,
                            kw_conveyor_inspect, kw_compressor_001, kw_chiller_001, meter_epoch_ms)
SELECT 1000 * extract(epoch FROM '2024-03-09 11:00Z'::timestamptz) + s * 1000,
       meter, demand, drive, press, '5', '4', '1', '1', '1', '5', '2',
       (1000 * extract(epoch FROM '2024-03-09 11:00Z'::timestamptz)::bigint +
        CASE WHEN s >= 225 THEN 225000 WHEN s >= 120 THEN 120000 ELSE 0 END)::text
FROM (VALUES (-5,'0','999','2','1'), (0,'10','22','2','1'), (30,'10.2','24','2','3'),
             (60,'10.4','26','2','5'), (60,'10.4','26','2','5'), (90,'10.6','22','2','1'),
             (105,'10.7','22','2','1'), (120,'0','22','2','1'), (150,'0.1','22','2','1'),
             (195,'2','22','2','1'), (210,'2.1','22','2','1'), (225,'0','20',NULL,'1'),
             (240,'0.1','20',NULL,'1'), (255,'0.2','20',NULL,'-2')) f(s, meter, demand, drive, press);

SET LOCAL ROLE acme_reader;
DO $$
DECLARE
    t timestamptz := '2024-03-09 11:00Z';
    finish timestamptz := t + interval '120 seconds';
    edge timestamptz := '2024-11-03 11:00Z';
    m record;
BEGIN
    SELECT raw, expected, public.history_number(raw) AS actual INTO m
    FROM (VALUES (NULL, NULL::double precision), ('', NULL), ('{{value}}', NULL),
                 ('0', 0), ('0012.50', 12.5), ('2.', 2), ('+3', 3), ('-0.25', -0.25),
                 ('1e3', 1000), ('-2E-1', -0.2), ('.5', NULL), ('-.5', NULL),
                 ('NaN', NULL), ('Infinity', NULL), ('-Infinity', NULL),
                 ('1e309', NULL), (repeat('9', 309), NULL), (repeat('0', 32) || '7', 7),
                 ('1.2.3', NULL), ('1e+', NULL), ('1x', NULL), (' 1', NULL)) samples(raw, expected)
    WHERE public.history_number(raw) IS DISTINCT FROM expected LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION 'History number differs from original parsing rules: %', m;
    END IF;

    IF (SELECT planned_s FROM ops_shifts('first', '2024-03-10 03:00Z', '2024-03-10 10:00Z', 'Night'))
        IS DISTINCT FROM 24300 OR
       (SELECT planned_s FROM ops_shifts('first', '2024-11-03 02:00Z', edge + interval '1 day', 'Night'))
        IS DISTINCT FROM 31500 THEN
        RAISE EXCEPTION 'Civil night must span 7 or 9 hours less one physical break';
    END IF;
    IF NOT EXISTS (SELECT FROM ops_shifts('first', t - interval '3 hours', finish, 'All')
                   WHERE shift_name = 'Day' AND starts_at = t AND ends_at = finish AND planned_s = 120)
       OR EXISTS (SELECT FROM ops_shifts('next', t, edge, 'All'))
       OR EXISTS (SELECT FROM ops_shifts('first', finish, finish, 'All')) THEN
        RAISE EXCEPTION 'Run bounds or empty selection ignored';
    END IF;
    SELECT * INTO STRICT m FROM ops_period('first', t - interval '1 hour', finish, 'Day');
    IF (m.planned_s, m.target_parts, m.started, m.good, m.scrap, m.downtime_s)
        IS DISTINCT FROM (120::numeric, 10::numeric, 2::numeric, 1::numeric, 1::numeric, 30::numeric)
       OR (m.availability, m.performance, m.quality, m.oee)
        IS DISTINCT FROM (0.75, 1::numeric, 0.5, 0.375) THEN
        RAISE EXCEPTION 'Expected accepted plan, physical output and union of two stops: %', m;
    END IF;
    IF (m.kwh, m.peak_kw, m.energy_cost_usd, m.usd_per_good, m.energy_coverage)
        IS DISTINCT FROM (0.7, 26::numeric, 0.084, 0.084, 'complete'::text) THEN
        RAISE EXCEPTION 'Duplicates, adjacent run or exclusive end changed energy: %', m;
    END IF;
    SELECT * INTO STRICT m FROM ops_period('first', t + interval '60 seconds', finish, 'Day');
    IF m.downtime_s IS DISTINCT FROM 0 OR m.availability IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION 'Prior stop in the Edge lookback charged to a later selection: %', m;
    END IF;
    SELECT * INTO STRICT m FROM ops_period('first', t + interval '15 seconds', t + interval '23 seconds', 'Day');
    IF m.downtime_s IS DISTINCT FROM 8 THEN
        RAISE EXCEPTION 'Confirmed overlapping stops cross both cutoffs: %', m;
    END IF;
    SELECT * INTO STRICT m FROM ops_period('first', '2024-03-09 18:59Z', '2024-03-10 10:01Z', 'Day');
    IF m.planned_s IS DISTINCT FROM 120 OR m.downtime_s IS DISTINCT FROM 0
       OR m.availability IS DISTINCT FROM 1 OR m.performance IS DISTINCT FROM 0 THEN
        RAISE EXCEPTION 'Afternoon observation gap contaminated consecutive Day windows: %', m;
    END IF;
    SELECT * INTO STRICT m FROM ops_period('next', edge, edge + interval '120 seconds', 'Day');
    IF m.state IS DISTINCT FROM 'unknown' OR m.availability IS NOT NULL THEN
        RAISE EXCEPTION 'First sample beyond one minute plus one emission interval accepted: %', m;
    END IF;
    SELECT * INTO STRICT m FROM ops_period('first', t + interval '1 second', finish, 'All');
    IF m.state IS DISTINCT FROM 'unknown' OR m.availability IS NOT NULL THEN
        RAISE EXCEPTION 'A later same-run selection received a cold-start allowance: %', m;
    END IF;
    SELECT * INTO STRICT m FROM ops_period('first', t, t + interval '60 seconds', 'All');
    IF m.state IS DISTINCT FROM 'warming up' OR m.oee IS NOT NULL THEN
        RAISE EXCEPTION 'Empty startup frames supplied period evidence: %', m;
    END IF;
    SELECT * INTO STRICT m FROM ops_period('first', t, t + interval '90 seconds', 'All');
    IF m.good IS DISTINCT FROM 0 OR m.usd_per_good IS NOT NULL OR m.kwh IS DISTINCT FROM 0.4 THEN
        RAISE EXCEPTION 'No output, no per-part cost: %', m;
    END IF;
    SELECT * INTO STRICT m FROM ops_period('first', t, t + interval '220 seconds', 'All');
    IF m.kwh IS DISTINCT FROM 0.9 OR m.energy_coverage IS DISTINCT FROM 'partial' OR m.energy_cost_usd IS NOT NULL
       OR m.oee IS NOT NULL OR m.availability IS NOT NULL OR m.quality IS NOT NULL
       OR m.good IS DISTINCT FROM 1 OR m.state IS DISTINCT FROM 'unknown' THEN
        RAISE EXCEPTION 'Reset, three missed beats or incomplete serial counted as continuous: %', m;
    END IF;
    SELECT * INTO STRICT m FROM ops_period('first', t, t + interval '255 seconds', 'All');
    IF m.state IS DISTINCT FROM 'stale' OR m.availability IS NOT NULL OR m.performance IS NOT NULL
       OR m.kwh IS DISTINCT FROM 1 OR m.energy_coverage IS DISTINCT FROM 'partial' THEN
        RAISE EXCEPTION 'Stale line frames or changed load coverage scored as continuous: %', m;
    END IF;
    SELECT * INTO STRICT m FROM ops_period('first', t + interval '225 seconds', t + interval '255 seconds', 'All');
    IF m.kwh IS DISTINCT FROM 0.1 OR m.energy_coverage IS DISTINCT FROM 'partial' OR m.usd_per_good IS NOT NULL THEN
        RAISE EXCEPTION 'Missing drive must leave a labelled subtotal only: %', m;
    END IF;
    SELECT * INTO STRICT m FROM ops_period('first', t + interval '14380 seconds', t + interval '15320 seconds', 'All');
    IF m.planned_s IS DISTINCT FROM 40 OR m.downtime_s IS DISTINCT FROM 20 OR m.availability IS NOT NULL THEN
        RAISE EXCEPTION 'Break overlap or missing line evidence mishandled: %', m;
    END IF;
    SELECT * INTO STRICT m FROM ops_period('first', t, finish, 'Night');
    IF m.state IS DISTINCT FROM 'missing' OR m.kwh IS NOT NULL OR m.good IS NOT NULL
       OR m.planned_s IS NOT NULL OR m.downtime_s IS NOT NULL OR m.last_seen IS NOT NULL THEN
        RAISE EXCEPTION 'Empty shift must not use other observations: %', m;
    END IF;
    IF (SELECT count(*) FROM ops_routes('first', t, finish, 'All') WHERE driver_status = 'unknown') <> 11
       OR NOT EXISTS (SELECT FROM ops_routes('first', t, finish, 'All') WHERE asset = 'press-op40'
                      AND quality = 'recent' AND age_s = 15 AND expected_s = 15)
       OR NOT EXISTS (SELECT FROM ops_routes('first', t, finish, 'All') WHERE asset = 'pump-coolant'
                      AND quality = 'stale' AND age_s = 40)
       OR NOT EXISTS (SELECT FROM ops_routes('first', t, finish, 'All') WHERE asset = 'genset-001'
                      AND quality = 'missing' AND observed_at IS NULL)
       OR NOT EXISTS (SELECT FROM ops_routes('first', t, t + interval '270 seconds', 'All')
                      WHERE asset = 'press-op40' AND quality = 'bad') THEN
        RAISE EXCEPTION 'Route evidence must not assert driver health or borrow later observations';
    END IF;
    IF has_function_privilege('acme', 'ops_period(text,timestamptz,timestamptz,text)', 'EXECUTE')
       OR has_function_privilege('detroit_business', 'ops_routes(text,timestamptz,timestamptz,text)', 'EXECUTE')
       OR has_function_privilege('acme_reader', 'ops_windows(text,timestamptz,timestamptz,text)', 'EXECUTE') THEN
        RAISE EXCEPTION 'Reporting grants exceeded';
    END IF;
END $$;
RESET ROLE;
SAVEPOINT evidence;
DO $$
DECLARE t timestamptz := '2024-03-09 13:00Z'; ms bigint := 1000 * extract(epoch FROM t - interval '10 min'); f record;
BEGIN
    INSERT INTO downtime_events (site, area, line, station, category, reason, event_id, status, started_ms, ended_ms)
    VALUES ('Detroit','Production','Line-1','press-op40','down_unplanned','air','prior','closed',ms,ms+1000);
    INSERT INTO history_line1_oee (observed_ms, line_availability, window_min)
    SELECT 1000 * extract(epoch FROM t) + s * 1000, '0.9997', '60.000001' FROM generate_series(0,45,15) s;
    IF NOT EXISTS (SELECT FROM ops_period('first',t,t+interval '1 minute','Day') WHERE availability=1 AND downtime_s=0)
    THEN RAISE EXCEPTION 'Rounded one-second prior loss contaminated a healthy minute'; END IF;
    UPDATE history_line1_oee SET window_min='1.000001' WHERE time=t;
    IF EXISTS (SELECT FROM ops_period('first',t,t+interval '1 minute','Day') WHERE availability IS NOT NULL)
    THEN RAISE EXCEPTION 'Minute-wide frame used a stop ten minutes earlier'; END IF;
    FOR f IN SELECT * FROM (VALUES ('0.9997','0.9990',ARRAY['59.2','59.4','59.7','59.9']),
                                  ('0.99','0.50',ARRAY['60','60','60','60'])) cases(initial,later,widths) LOOP
        UPDATE history_line1_oee SET window_min=width, line_availability=CASE WHEN time=t THEN f.initial ELSE f.later END
        FROM unnest(f.widths) WITH ORDINALITY frames(width,n) WHERE time=t+(n-1)*interval '15 seconds';
        IF NOT EXISTS (SELECT FROM ops_period('first',t,t+interval '1 minute','Day')
                       WHERE state='unknown' AND availability IS NULL AND downtime_s IS NULL AND performance IS NULL)
        THEN RAISE EXCEPTION 'Prior second of downtime excused a decline from % to %', f.initial, f.later; END IF;
    END LOOP;
END $$;
ROLLBACK TO evidence;
UPDATE business_cursor SET receipts_through = '2024-03-09 19:00Z';
INSERT INTO history_line1_oee (observed_ms, line_availability, window_min)
SELECT 1000 * extract(epoch FROM '2024-03-09 15:01Z'::timestamptz) + s * 1000, round(1-10.0/(3540-s),4)::text,'60'
FROM generate_series(0, 45, 15) s;
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM ops_period('first', '2024-03-09 15:01Z', '2024-03-09 15:02Z', 'Day')
                   WHERE state = 'planned break' AND planned_s = 0 AND downtime_s = 0 AND availability IS NULL) THEN
        RAISE EXCEPTION 'Rolling loss before a natural break counted against unplanned time';
    END IF;
    IF NOT EXISTS (SELECT FROM ops_period('first', '2024-03-09 18:59Z', '2024-03-09 21:00Z', 'Day')
                   WHERE state = 'observed' AND good = 0 AND performance = 0) THEN
        RAISE EXCEPTION 'Receipt freshness ignored the selected shift cutoff';
    END IF;
END $$;
ROLLBACK TO evidence;
DELETE FROM downtime_events WHERE event_id IN ('a','b');
DO $$ BEGIN
    IF NOT EXISTS (SELECT FROM ops_period('first', '2024-03-09 11:00Z', '2024-03-09 11:02Z', 'Day')
                   WHERE state = 'unknown' AND downtime_s IS NULL AND availability IS NULL
                     AND performance IS NULL AND oee IS NULL AND good = 1)
    THEN RAISE EXCEPTION 'Fresh degraded Edge frames with missing stop transitions reported healthy'; END IF;
END $$;
ROLLBACK TO evidence;
DO $$
DECLARE
    t timestamptz := '2024-03-09 11:00Z';
    cutoff timestamptz := t + interval '120 seconds';
    watermark timestamptz;
BEGIN
    UPDATE business_cursor SET receipts_through = cutoff - interval '15 seconds';
    IF NOT EXISTS (SELECT FROM ops_period('first', t, cutoff, 'Day')
                   WHERE state = 'observed' AND good = 1 AND usd_per_good = 0.084) THEN
        RAISE EXCEPTION 'Receipt grace period rejected';
    END IF;
    FOREACH watermark IN ARRAY ARRAY[cutoff - interval '15.001 seconds', NULL] LOOP
        UPDATE business_cursor SET receipts_through = watermark;
        IF NOT EXISTS (SELECT FROM ops_period('first', t, cutoff, 'Day')
                       WHERE state = 'unknown' AND started IS NULL AND good IS NULL AND scrap IS NULL
                         AND performance IS NULL AND quality IS NULL AND oee IS NULL AND usd_per_good IS NULL
                         AND availability = 0.75 AND energy_cost_usd = 0.084 AND target_parts = 10) THEN
            RAISE EXCEPTION 'Edge cadence concealed incomplete receipt coverage at %', watermark;
        END IF;
    END LOOP;
END $$;
ROLLBACK TO evidence;
UPDATE business_receipts SET occurred_at = '2024-03-09 11:01:55Z' WHERE serial_id = 'C';
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM ops_period('first', '2024-03-09 11:00Z', '2024-03-09 11:02Z', 'Day')
                   WHERE good = 1 AND quality IS NULL AND energy_cost_usd = 0.084 AND usd_per_good IS NULL) THEN
        RAISE EXCEPTION 'Priced incomplete pack denominator or discarded confirmed receipts';
    END IF;
END $$;
ROLLBACK TO evidence;
UPDATE history_energy SET kwh_plant = '10.2', meter_epoch_ms = observed_ms::text
WHERE time = '2024-03-09 11:01Z';
UPDATE history_energy SET meter_epoch_ms = (SELECT min(meter_epoch_ms) FROM history_energy WHERE time = '2024-03-09 11:01Z')
WHERE time > '2024-03-09 11:01Z' AND time < '2024-03-09 11:02Z';
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM ops_period('first', '2024-03-09 11:00Z', '2024-03-09 11:02Z', 'Day')
                   WHERE kwh = 0.7 AND energy_coverage = 'partial' AND energy_cost_usd IS NULL) THEN
        RAISE EXCEPTION 'Equal readings across an integration restart counted as continuous';
    END IF;
    UPDATE history_energy SET kwh_plant = '10.4' WHERE time = '2024-03-09 11:01Z';
    IF NOT EXISTS (SELECT FROM ops_period('first', '2024-03-09 11:00Z', '2024-03-09 11:02Z', 'Day')
                   WHERE kwh = 0.5 AND energy_coverage = 'partial' AND energy_cost_usd IS NULL) THEN
        RAISE EXCEPTION 'Positive delta crossed a meter reset';
    END IF;
    UPDATE history_energy SET meter_epoch_ms = NULL WHERE time <= '2024-03-09 11:00:30Z';
    IF NOT EXISTS (SELECT FROM ops_period('first', '2024-03-09 11:00Z', '2024-03-09 11:02Z', 'Day')
                   WHERE kwh = 0.3 AND peak_kw = 26 AND energy_coverage = 'partial' AND energy_cost_usd IS NULL) THEN
        RAISE EXCEPTION 'Legacy history inferred continuity or erased post-upgrade evidence';
    END IF;
END $$;
ROLLBACK TO evidence;
INSERT INTO history_line1_oee (observed_ms, line_availability, cnc_op10_availability)
SELECT 1000 * extract(epoch FROM '2024-11-03 11:00Z'::timestamptz) + s * 1000,
       CASE WHEN s = 151 THEN '1' END, CASE WHEN s > 1 THEN '1' END
FROM unnest(ARRAY[1, 16, 31, 46, 61, 151]) s;
SET LOCAL ROLE acme_reader;
DO $$
DECLARE
    t timestamptz := '2024-11-03 11:00Z';
BEGIN
    IF NOT EXISTS (SELECT FROM ops_period('next', t, t + interval '120 seconds', 'Day')
                   WHERE availability = 1 AND performance = 0 AND state = 'observed') THEN
        RAISE EXCEPTION 'Observed legacy startup cadence with first ready frame at +76s was rejected';
    END IF;
    IF NOT EXISTS (SELECT FROM ops_period('next', t, t + interval '160 seconds', 'Day')
                   WHERE availability IS NULL AND state = 'unknown') THEN
        RAISE EXCEPTION 'Observed startup excused a later 45-second gap';
    END IF;
END $$;
RESET ROLE;
SAVEPOINT staggered;
UPDATE history_line1_oee SET observed_ms = observed_ms + frame * 100
FROM generate_series(0, 7) AS frames(frame)
WHERE time = '2024-11-03 11:00:01Z'::timestamptz + frame * interval '15 seconds';
SET LOCAL ROLE acme_reader;
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM ops_period('next', '2024-11-03 11:00Z', '2024-11-03 11:02Z', 'Day')
                   WHERE availability = 1 AND performance = 0 AND state = 'observed') THEN
        RAISE EXCEPTION 'Staggered CNC startup with continuous 15.1s frames and readiness at +76.5s rejected';
    END IF;
END $$;
RESET ROLE;
UPDATE history_line1_oee SET observed_ms = observed_ms + 1000 WHERE time >= '2024-11-03 11:01:01Z';
SET LOCAL ROLE acme_reader;
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM ops_period('next', '2024-11-03 11:00Z', '2024-11-03 11:02Z', 'Day')
                   WHERE availability IS NULL AND state = 'unknown') THEN
        RAISE EXCEPTION 'Legacy startup skew exceeding one poll was accepted';
    END IF;
END $$;
ROLLBACK TO staggered;
DELETE FROM history_line1_oee WHERE time = '2024-11-03 11:00:31Z';
INSERT INTO history_energy (observed_ms, kwh_plant, kw_plant, kw_vfd_001, kw_press_op40,
                            kw_cnc_op10, kw_cnc_op20, kw_robot_transfer, kw_robot_pack,
                            kw_conveyor_inspect, kw_compressor_001, kw_chiller_001, meter_epoch_ms)
SELECT observed_ms, kwh_plant, kw_plant, kw_vfd_001, kw_press_op40,
       kw_cnc_op20, kw_cnc_op10, kw_robot_transfer, kw_robot_pack,
       kw_conveyor_inspect, kw_compressor_001, kw_chiller_001, meter_epoch_ms
FROM history_energy WHERE time = '2024-03-09 11:01:45Z';
INSERT INTO history_line1_oee (observed_ms, line_availability)
VALUES (1000 * extract(epoch FROM '2024-03-09 11:01:15Z'::timestamptz), NULL);
SET LOCAL ROLE acme_reader;
DO $$
DECLARE
    m record;
BEGIN
    IF NOT EXISTS (SELECT FROM ops_period('next', '2024-11-03 11:00Z', '2024-11-03 11:02Z', 'Day')
                   WHERE availability IS NULL AND state = 'unknown') THEN
        RAISE EXCEPTION 'Interrupted legacy startup counted as continuous evidence';
    END IF;
    SELECT * INTO STRICT m FROM ops_period('first', '2024-03-09 11:00Z', '2024-03-09 11:02Z', 'Day');
    IF m.energy_coverage IS DISTINCT FROM 'partial' OR m.kwh IS DISTINCT FROM 0.6
       OR m.energy_cost_usd IS NOT NULL OR m.usd_per_good IS NOT NULL THEN
        RAISE EXCEPTION 'Conflicting device loads with matching aggregate were priced: %', m;
    END IF;
    IF m.availability IS NOT NULL OR m.state IS DISTINCT FROM 'unknown' THEN
        RAISE EXCEPTION 'Missing frame after initial readiness ignored: %', m;
    END IF;
END $$;
RESET ROLE;
INSERT INTO history_asset_health (observed_ms, health_cnc_op10, health_cnc_op20, health_press_op40,
                                  health_conveyor_inspect, health_pump_coolant, worst_asset)
SELECT 1000 * extract(epoch FROM '2024-11-03 11:00Z'::timestamptz) + s * 1000,
       '95', op20, '101', mqtt, mqtt, 'cnc-op20'
FROM (VALUES (-10,'90','80'), (0,'90','80'), (30,'90',''), (50,'90',''), (50,'89',''),
             (52,'90','82')) f(s, op20, mqtt);
INSERT INTO history_energy (observed_ms, kw_cnc_op10, kw_conveyor_inspect, kw_robot_pack)
SELECT 1000 * extract(epoch FROM '2024-11-03 11:00Z'::timestamptz) + s * 1000, '4', mqtt, pack
FROM (VALUES (0,'2','1'), (5,'',''), (55,'2','1')) f(s, mqtt, pack);
SET LOCAL ROLE acme_reader;
DO $$
DECLARE
    t timestamptz := '2024-11-03 11:00Z';
    cutoff timestamptz := t + interval '52 seconds';
BEGIN
    IF NOT (SELECT count(*) = 11 AND count(DISTINCT asset) = 11 AND bool_and(driver_status IS NOT DISTINCT FROM 'unknown')
            AND count(*) FILTER (WHERE protocol = 'MQTT' AND quality = 'stale' AND age_s = 52
                                 AND expected_s = 10 AND observed_at = t) = 2
            AND count(*) FILTER (WHERE asset = 'cnc-op10' AND quality = 'recent' AND age_s = 2
                                 AND route = 'kpi_asset_health.health_cnc_op10' AND expected_s = 10) = 1
            AND count(*) FILTER (WHERE asset IN ('cnc-op20','press-op40') AND quality = 'bad') = 2
            AND count(*) FILTER (WHERE asset = 'robot-pack' AND quality = 'stale' AND age_s = 52) = 1
            AND count(*) FILTER (WHERE asset IN ('vfd-001','genset-001') AND quality = 'missing') = 2
            FROM ops_routes('next', t, cutoff, 'All')) THEN
        RAISE EXCEPTION 'MQTT outage erased prior evidence, hid bad scores or aged independent routes';
    END IF;
    IF EXISTS (SELECT FROM ops_routes('next', t + interval '1 second', cutoff, 'Day')
               WHERE protocol = 'MQTT' AND observed_at IS NOT NULL)
       OR EXISTS (SELECT FROM ops_routes('first', t - interval '1 minute', cutoff, 'All')
                  WHERE observed_at >= t) THEN
        RAISE EXCEPTION 'Route evidence crossed a slice or run boundary';
    END IF;
    IF (SELECT count(*) FROM ops_routes('next', t, t + interval '56 seconds', 'All')
        WHERE quality = 'recent' AND ((asset = 'pump-coolant' AND age_s = 4 AND expected_s = 10)
           OR (asset = 'conveyor-inspect' AND age_s = 1 AND expected_s = 15
               AND route = 'kpi_energy.kw_conveyor_inspect'))) <> 2 THEN
        RAISE EXCEPTION 'Reconnected MQTT routes did not use their newest measurements';
    END IF;
END $$;
RESET ROLE;
INSERT INTO business_orders
    (request_seq, run_id, order_id, lot_seq, product, revision, material, quantity, planned_at)
SELECT 10 + n, 'loss', 'sample-' || n, n, 'DET-A', CASE WHEN n = 3 THEN 'A2' ELSE 'A1' END, '4140', 10,
       '2025-01-01 11:00Z'::timestamptz + n * interval '24 hours'
FROM generate_series(1, 6) days(n);
INSERT INTO business_acceptances SELECT order_id, planned_at FROM business_orders WHERE run_id = 'loss';
INSERT INTO business_receipts
    (source_seq, order_id, serial_id, station, disposition, occurred_at, history, previous_state)
SELECT lot_seq * 100 + i * 2 + step, order_id, order_id || '-' || i, station, 'good',
       planned_at + CASE WHEN lot_seq = 1 THEN 30 + (2 * i + step - 2) * 80
                         WHEN lot_seq = 5 AND i = 3 AND step = 1 THEN 285
                         ELSE 30 + (i - 1) * (CASE lot_seq WHEN 5 THEN 60 WHEN 2 THEN 70 ELSE 105 END) + step * 30 END
                    * interval '1 second', '[]', prior
FROM business_orders CROSS JOIN LATERAL generate_series(1, CASE lot_seq WHEN 1 THEN 2 WHEN 2 THEN 4 ELSE 3 END) pieces(i)
CROSS JOIN (VALUES (0,'cnc-op10','reserved'),(1,'robot-pack','conveyor-inspect')) stations(step,station,prior)
WHERE run_id = 'loss';
INSERT INTO history_line1_oee (observed_ms, line_availability)
SELECT 1000 * extract(epoch FROM planned_at) + s * 1000,
       CASE WHEN lot_seq = 5 AND s > 190 THEN (1 - (least(s,280) - 190)::numeric/s)::text
            WHEN lot_seq = 1 THEN '1.000001' ELSE '1' END
FROM business_orders CROSS JOIN generate_series(0, 285, 15) frames(s)
WHERE run_id = 'loss' AND (lot_seq <> 4 OR s <= 255);
INSERT INTO downtime_events (site, area, line, station, category, reason, event_id, status, started_ms, ended_ms)
SELECT 'Detroit', 'Production', 'Line-1', station, 'down_unplanned', 'air', station, status,
       1000 * (extract(epoch FROM planned_at) + a),
       CASE WHEN status = 'closed' THEN 1000 * (extract(epoch FROM planned_at) + b) END
FROM business_orders CROSS JOIN (VALUES ('press-op40', 190, 250), ('robot-pack', 220, 280)) stops(station,a,b)
CROSS JOIN (VALUES ('open'), ('closed')) transitions(status) WHERE order_id = 'sample-5';
SET LOCAL ROLE acme_reader;
DO $$
DECLARE
    t timestamptz := '2025-01-06 11:00Z';
    m record;
BEGIN
    SELECT * INTO STRICT m FROM ops_loss_estimate('loss', t - interval '24 hours', t + interval '5 minutes', 'All');
    IF (m.estimate, m.low, m.high, m.matched_windows) IS DISTINCT FROM (0.9, 0.6, 1.2, 2) THEN
        RAISE EXCEPTION 'Expected 90 unioned seconds at 2 and 4 good per 300s, excluding stale, other revision and future: %', m;
    END IF;
    SELECT * INTO STRICT m FROM ops_loss_estimate('loss', t, t + interval '270 seconds', 'Day');
    IF m.estimate IS NOT NULL OR m.matched_windows IS DISTINCT FROM 0 THEN
        RAISE EXCEPTION 'Used a stop closure beyond the cutoff: %', m;
    END IF;
    SELECT * INTO STRICT m FROM ops_loss_estimate('loss', t - interval '96 hours', t - interval '96 hours' + interval '5 minutes', 'Day');
    IF m.estimate IS NOT NULL OR m.low IS NOT NULL OR m.high IS NOT NULL OR m.matched_windows IS DISTINCT FROM 0 THEN
        RAISE EXCEPTION 'No earlier history must not produce a zero estimate: %', m;
    END IF;
    IF has_function_privilege('acme', 'ops_loss_estimate(text,timestamptz,timestamptz,text)', 'EXECUTE')
       OR has_function_privilege('detroit_business', 'ops_loss_estimate(text,timestamptz,timestamptz,text)', 'EXECUTE') THEN
        RAISE EXCEPTION 'Loss reporting exposed to a writer';
    END IF;
END $$;
RESET ROLE;
SAVEPOINT incomplete;
UPDATE business_acceptances SET accepted_at = accepted_at + interval '20 seconds' WHERE order_id = 'sample-1';
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM ops_loss_estimate('loss', '2025-01-06 11:00Z', '2025-01-06 11:05Z', 'Day')
                   WHERE estimate IS NULL AND matched_windows = 1) THEN
        RAISE EXCEPTION 'Control spent planned time waiting for release despite timely receipts';
    END IF;
END $$;
ROLLBACK TO incomplete;
UPDATE business_orders SET quantity = 2 WHERE order_id = 'sample-1';
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM ops_loss_estimate('loss', '2025-01-06 11:00Z', '2025-01-06 11:05Z', 'Day')
                   WHERE estimate IS NULL AND matched_windows = 1) THEN
        RAISE EXCEPTION 'Control counted planned time after the last order finished';
    END IF;
END $$;
ROLLBACK TO incomplete;
DELETE FROM business_receipts WHERE order_id = 'sample-2' AND serial_id <> 'sample-2-1';
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM ops_loss_estimate('loss', '2025-01-06 11:00Z', '2025-01-06 11:05Z', 'Day')
                   WHERE estimate IS NULL AND matched_windows = 1) THEN
        RAISE EXCEPTION 'Continuous Edge frames concealed a stalled control receipt stream';
    END IF;
END $$;
ROLLBACK TO incomplete;
DELETE FROM business_receipts WHERE order_id = 'sample-5' AND occurred_at >= '2025-01-06 11:04Z';
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM ops_loss_estimate('loss', '2025-01-06 11:00Z', '2025-01-06 11:05Z', 'Day')
                   WHERE estimate IS NULL AND matched_windows = 0) THEN
        RAISE EXCEPTION 'Focus missing receipt coverage after confirmed stop';
    END IF;
END $$;
ROLLBACK TO incomplete;
SAVEPOINT unhealthy_control;
UPDATE history_line1_oee SET line_availability = '0.8' WHERE time = '2025-01-02 11:03Z';
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM ops_loss_estimate('loss', '2025-01-06 11:00Z', '2025-01-06 11:05Z', 'Day')
                   WHERE estimate IS NULL AND low IS NULL AND high IS NULL AND matched_windows = 1) THEN
        RAISE EXCEPTION 'One healthy control cannot establish an observed range';
    END IF;
END $$;
ROLLBACK TO unhealthy_control;
DELETE FROM history_line1_oee WHERE time >= '2025-01-06 11:04:30Z' AND time < '2025-01-06 11:05Z';
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM ops_loss_estimate('loss', '2025-01-06 11:00Z', '2025-01-06 11:05Z', 'Day')
                   WHERE estimate IS NULL AND matched_windows = 0) THEN
        RAISE EXCEPTION 'Stale focus accepted despite missing final heartbeats';
    END IF;
END $$;
ROLLBACK;

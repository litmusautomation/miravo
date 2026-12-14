\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, public;

CREATE OR REPLACE FUNCTION public.ops_windows(p_run text, p_from timestamptz, p_to timestamptz, p_shift text)
RETURNS TABLE (shift_name text, starts_at timestamptz, ends_at timestamptz, planned tstzmultirange)
LANGUAGE sql STABLE STRICT AS $$
    WITH bounds AS (
        SELECT started_at AS anchor, greatest(started_at, p_from) AS lo,
               least(ended_at, p_to, statement_timestamp()) AS hi
        FROM public.ops_runs WHERE run_id = p_run
    ), civil AS (
        SELECT anchor, name,
               greatest(lo, local_start AT TIME ZONE 'America/Detroit') AS a,
               least(hi, (local_start + interval '8 hours') AT TIME ZONE 'America/Detroit') AS b
        FROM bounds CROSS JOIN LATERAL generate_series(
            date_trunc('day', lo AT TIME ZONE 'America/Detroit') - interval '1 day',
            hi AT TIME ZONE 'America/Detroit', interval '1 day') AS days(d)
        CROSS JOIN (VALUES ('Day', 6), ('Afternoon', 14), ('Night', 22)) AS shifts(name, h)
        CROSS JOIN LATERAL (SELECT d + h * interval '1 hour' AS local_start) AS start_time
        WHERE lo < hi AND p_shift IN ('All', name)
    )
    SELECT name, a, b, tstzmultirange(tstzrange(a, b, '[)')) - coalesce((
        SELECT range_agg(tstzrange(pause, pause + interval '15 minutes', '[)'))
        FROM generate_series(date_bin(interval '8 hours', a, anchor + interval '4 hours'),
                             b, interval '8 hours') AS pauses(pause)
    ), '{}'::tstzmultirange)
    FROM civil WHERE a < b
$$;

CREATE OR REPLACE FUNCTION public.ops_shifts(p_run text, p_from timestamptz, p_to timestamptz, p_shift text)
RETURNS TABLE (shift_name text, starts_at timestamptz, ends_at timestamptz, planned_s numeric)
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT w.shift_name, w.starts_at, w.ends_at,
           coalesce((SELECT sum(extract(epoch FROM upper(r) - lower(r))) FROM unnest(w.planned) AS u(r)), 0)
    FROM public.ops_windows(p_run, p_from, p_to, p_shift) w ORDER BY w.starts_at
$$;

-- Parsing depends only on the input and statement settings. VOLATILE forces a sort of the entire KPI view before LIMIT.
-- Leave non-STRICT for inlining. Only bounded unsigned decimals can skip input validation.
CREATE OR REPLACE FUNCTION public.history_number(raw text) RETURNS double precision
LANGUAGE sql STABLE PARALLEL SAFE AS $$
    SELECT CASE WHEN octet_length(raw) BETWEEN 1 AND 32 AND ascii(raw) BETWEEN 48 AND 57
                     AND translate(raw, '0123456789', '') COLLATE "C" IN ('', '.')
                THEN raw::double precision
                WHEN raw ~ '^[+-]?[0-9]' AND pg_input_is_valid(raw, 'double precision')
                THEN raw::double precision END
$$;

CREATE OR REPLACE FUNCTION public.ops_routes(p_run text, p_from timestamptz, p_to timestamptz, p_shift text)
RETURNS TABLE (asset text, display_tag text, protocol text, route text, quality text, driver_status text,
               observed_at timestamptz, age_s numeric, expected_s numeric)
LANGUAGE sql STABLE STRICT SET search_path = pg_catalog AS $$
    WITH selected AS MATERIALIZED (
        SELECT lower(r) AS starts_at, upper(r) AS ends_at
        FROM (SELECT range_agg(tstzrange(starts_at, ends_at, '[)')) AS spans
              FROM public.ops_shifts(p_run, p_from, p_to, p_shift)) w
        CROSS JOIN LATERAL unnest(spans) AS u(r) ORDER BY upper(r) DESC LIMIT 1
    ), devices(id, tag, source, health, energy) AS (VALUES
        ('cnc-op10','DET-L01-OP10','OPC UA','health_cnc_op10','kw_cnc_op10'),
        ('cnc-op20','DET-L01-OP20','OPC UA','health_cnc_op20','kw_cnc_op20'),
        ('robot-transfer','DET-L01-RB01','OPC UA',NULL,'kw_robot_transfer'),
        ('press-op40','DET-L01-OP40','S7','health_press_op40','kw_press_op40'),
        ('conveyor-inspect','DET-L01-CV01','MQTT','health_conveyor_inspect','kw_conveyor_inspect'),
        ('robot-pack','DET-L01-RB02','OPC UA',NULL,'kw_robot_pack'),
        ('compressor-001','DET-UTL-AC01','Modbus TCP','health_compressor_001','kw_compressor_001'),
        ('chiller-001','DET-UTL-CH01','S7','health_chiller_001','kw_chiller_001'),
        ('pump-coolant','DET-UTL-P01','MQTT','health_pump_coolant',NULL),
        ('vfd-001','DET-UTL-VFD01','Modbus TCP',NULL,'kw_vfd_001'),
        ('genset-001','DET-UTL-G01','Modbus TCP',NULL,NULL)
    )
    SELECT id, tag, source, coalesce(path, 'kpi_asset_health.' || health, 'kpi_energy.' || energy, 'No history route'),
           CASE WHEN seen IS NULL THEN 'missing' WHEN bad THEN 'bad'
                WHEN age >= 3 * cadence THEN 'stale' ELSE 'recent' END,
           'unknown', seen, age, coalesce(cadence, CASE WHEN health IS NOT NULL THEN 10 WHEN energy IS NOT NULL THEN 15 END)
    FROM devices d LEFT JOIN selected s ON true
    LEFT JOIN LATERAL (
        (SELECT 'kpi_asset_health.' || health AS path, 10::numeric AS cadence, h.time AS seen,
                min(val) < 0 OR max(val) > 100.000001 OR min(val) <> max(val) OR count(val) <> count(*) AS bad
         FROM public.kpi_asset_health h
         CROSS JOIN LATERAL (SELECT CASE health
             WHEN 'health_cnc_op10' THEN h.health_cnc_op10
             WHEN 'health_cnc_op20' THEN h.health_cnc_op20
             WHEN 'health_press_op40' THEN h.health_press_op40
             WHEN 'health_conveyor_inspect' THEN h.health_conveyor_inspect
             WHEN 'health_compressor_001' THEN h.health_compressor_001
             WHEN 'health_chiller_001' THEN h.health_chiller_001
             WHEN 'health_pump_coolant' THEN h.health_pump_coolant END AS val) score
         WHERE health IS NOT NULL AND h.time >= s.starts_at AND h.time < s.ends_at
         GROUP BY h.time HAVING count(val) > 0 ORDER BY h.time DESC LIMIT 1)
        UNION ALL
        (SELECT 'kpi_energy.' || energy, 15::numeric, e.time,
                min(val) < 0 OR min(val) <> max(val) OR count(val) <> count(*)
         FROM public.kpi_energy e
         CROSS JOIN LATERAL (SELECT CASE energy
             WHEN 'kw_cnc_op10' THEN e.kw_cnc_op10
             WHEN 'kw_cnc_op20' THEN e.kw_cnc_op20
             WHEN 'kw_robot_transfer' THEN e.kw_robot_transfer
             WHEN 'kw_press_op40' THEN e.kw_press_op40
             WHEN 'kw_conveyor_inspect' THEN e.kw_conveyor_inspect
             WHEN 'kw_robot_pack' THEN e.kw_robot_pack
             WHEN 'kw_compressor_001' THEN e.kw_compressor_001
             WHEN 'kw_chiller_001' THEN e.kw_chiller_001
             WHEN 'kw_vfd_001' THEN e.kw_vfd_001 END AS val) load
         WHERE energy IS NOT NULL AND e.time >= s.starts_at AND e.time < s.ends_at
         GROUP BY e.time HAVING count(val) > 0 ORDER BY e.time DESC LIMIT 1)
        ORDER BY seen DESC, bad DESC, cadence LIMIT 1
    ) latest ON true
    CROSS JOIN LATERAL (SELECT extract(epoch FROM s.ends_at - seen) AS age) a
$$;

CREATE INDEX IF NOT EXISTS business_receipts_time ON public.business_receipts(occurred_at);

-- PostgreSQL 16 spent more time compiling than executing the one-hour dashboard query.
CREATE OR REPLACE FUNCTION public.ops_period(p_run text, p_from timestamptz, p_to timestamptz, p_shift text)
RETURNS TABLE (planned_s numeric, target_parts numeric, started numeric, good numeric, scrap numeric,
               downtime_s numeric, availability numeric, performance numeric, quality numeric, oee numeric,
               kwh numeric, peak_kw numeric, energy_cost_usd numeric, usd_per_good numeric,
               energy_coverage text, last_seen timestamptz, state text)
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
    WITH shifts AS (
        SELECT * FROM public.ops_windows(p_run, p_from, p_to, p_shift)
    ), selection AS (
        SELECT range_agg(tstzrange(starts_at, ends_at, '[)')) AS spans, range_agg(planned) AS active,
               (SELECT started_at FROM public.ops_runs WHERE run_id = p_run) AS anchor,
               min(starts_at) AS lo, max(ends_at) AS hi,
               coalesce((SELECT receipts_through FROM public.business_cursor WHERE singleton)
                        >= max(ends_at) - interval '15 seconds', false) AS caught_up
        FROM shifts
    ), windows AS (
        SELECT lower(r) AS a, upper(r) AS b, lower(r) = anchor AS startup
        FROM selection CROSS JOIN LATERAL unnest(spans) AS u(r)
    ), orders AS (
        SELECT o.order_id, o.quantity, x.accepted_at FROM public.business_orders o
        JOIN public.business_acceptances x USING (order_id) CROSS JOIN selection s
        WHERE o.run_id = p_run AND x.accepted_at >= o.planned_at AND x.accepted_at < s.hi
    ), plan AS (
        SELECT count(*) AS accepted, coalesce(sum(quantity) FILTER (WHERE spans @> accepted_at), 0) AS target
        FROM orders CROSS JOIN selection
    ), pieces AS (
        SELECT count(*) FILTER (WHERE station = 'cnc-op10')::numeric AS starts,
               count(*) FILTER (WHERE station = 'robot-pack' AND disposition = 'good'
                                AND previous_state <> 'gap')::numeric AS packed,
               count(*) FILTER (WHERE disposition = 'scrap' AND previous_state <> 'gap')::numeric AS rejected,
               bool_or(previous_state = 'gap') AS unresolved
        FROM public.business_receipts JOIN orders USING (order_id) CROSS JOIN selection
        WHERE occurred_at >= accepted_at AND occurred_at >= lo AND occurred_at < hi AND spans @> occurred_at
    ), stops AS (
        SELECT range_agg(tstzrange(d.clipped_start, d.clipped_end, '[)'))
                   FILTER (WHERE d.clipped_end IS NOT NULL) AS confirmed,
               bool_or(d.clipped_end IS NULL) AS uncertain
        FROM shifts s CROSS JOIN LATERAL public.ops_downtime(p_run, s.starts_at, s.ends_at) d
        WHERE (d.category = 'down_unplanned' OR d.category IS NULL)
          AND (d.line = 'Line-1' OR d.line IS NULL) AND (d.area = 'Production' OR d.area IS NULL)
          AND s.planned && tstzrange(d.clipped_start, coalesce(d.clipped_end, s.ends_at), '[)')
    ), history AS MATERIALIZED (
        SELECT d.clipped_start AS a, d.clipped_end AS b
        FROM selection s CROSS JOIN LATERAL public.ops_downtime(p_run, s.lo - interval '3604 seconds', s.hi) d
        WHERE d.clipped_end IS NOT NULL AND d.category = 'down_unplanned'
          AND d.line = 'Line-1' AND d.area = 'Production'
    ), rolling AS MATERIALIZED (
        -- A transition falls between polls (<3s). Union the earliest and latest
        -- possible stop spans separately, excluding physical breaks from both.
        SELECT s.starts_at, s.ends_at, planned_time,
               planned_time * coalesce(longest, '{}') AS possible,
               planned_time * coalesce(shortest, '{}') AS definite
        FROM shifts s CROSS JOIN LATERAL (
            SELECT range_agg(w.planned) AS planned_time
            FROM public.ops_windows(p_run, s.starts_at - interval '3604 seconds', s.ends_at, 'All') w
        ) calendar CROSS JOIN LATERAL (
            SELECT range_agg(tstzrange(a - interval '3 seconds', b)) AS longest,
                   range_agg(tstzrange(a, greatest(a, b - interval '3 seconds'))) AS shortest
            FROM history WHERE b > s.starts_at - interval '3604 seconds' AND a < s.ends_at
        ) bounds
    ), timing AS (
        SELECT (SELECT sum(extract(epoch FROM upper(r) - lower(r))) FROM unnest(active) AS u(r)) AS scheduled,
               coalesce((SELECT sum(extract(epoch FROM upper(r) - lower(r)))
                         FROM unnest(active * confirmed) AS u(r)), 0) AS lost, uncertain
        FROM selection CROSS JOIN stops
    ), line_status AS (
        SELECT max(last_at) AS seen, bool_and(complete) AS covered
        FROM windows w CROSS JOIN LATERAL (
            WITH frames AS (
                SELECT t, val, width, low_s, high_s,
                       CASE WHEN NOT isempty(max_loss) AND max_loss <@ tstzmultirange(inner_span)
                            THEN max_loss END AS enclosed,
                       fraction BETWEEN 0 AND 1 AND (fraction = 0 OR (NOT isempty(max_loss) AND
                           (SELECT sum(extract(epoch FROM upper(x)-lower(x))) FROM unnest(max_loss) x) >= low_s))
                       AND (isempty(min_loss) OR
                           (SELECT sum(extract(epoch FROM upper(x)-lower(x))) FROM unnest(min_loss) x) <= high_s)
                       AS consistent
                FROM rolling r CROSS JOIN LATERAL (
                    SELECT time AS t, public.history_number(line_availability) AS val,
                           CASE WHEN window_min IS NULL THEN 0
                                WHEN minutes BETWEEN 1 AND 60.000001 THEN round(minutes * 10) * 6 END AS width
                    FROM public.history_line1_oee
                    CROSS JOIN LATERAL (SELECT public.history_number(window_min) AS minutes) m
                    WHERE time >= r.starts_at AND time < r.ends_at OFFSET 0
                ) parsed CROSS JOIN LATERAL (
                    -- Edge rounds minutes to tenths (±3s). Its common cutoff can lag
                    -- the newest input by 4s. Legacy rows only bound the window to 1–60 min.
                    SELECT tstzrange(t - (least(3600, nullif(width, 0) + 3) + 4) * interval '1 second', t) AS outer_span,
                           tstzrange(t - greatest(60, width - 3) * interval '1 second', t - interval '4 seconds') AS inner_span
                ) spans CROSS JOIN LATERAL (
                    SELECT r.possible * tstzmultirange(outer_span) AS max_loss,
                           r.definite * tstzmultirange(inner_span) AS min_loss OFFSET 0
                ) losses CROSS JOIN LATERAL (
                    -- The reported ratio is rounded to four decimals; Edge offsets
                    -- integer results by 0.000001 to keep the payload type stable.
                    SELECT CASE val WHEN 1.000001 THEN 0 WHEN 0.000001 THEN 1 ELSE 1 - val::numeric END AS fraction,
                           tstzmultirange(tstzrange(least(lower(inner_span), upper(max_loss)), upper(inner_span))) AS required
                ) bounds CROSS JOIN LATERAL (
                    SELECT CASE WHEN NOT isempty(max_loss) THEN (fraction - 0.00005) * coalesce((
                               SELECT sum(extract(epoch FROM upper(x)-lower(x))) FROM unnest(r.planned_time * required) x
                           ), 0) END AS low_s,
                           CASE WHEN NOT isempty(max_loss) THEN (fraction + 0.00005) * (
                               SELECT sum(extract(epoch FROM upper(x)-lower(x)))
                               FROM unnest(r.planned_time * tstzmultirange(outer_span)) x
                           ) END AS high_s
                    OFFSET 0
                ) evidence WHERE r.starts_at >= w.a AND r.ends_at <= w.b
            ), reconciled AS (
                -- Fully enclosed stops have one duration. All frames containing the
                -- same union must admit a common loss despite rounding and poll skew.
                SELECT t, val, width, consistent AND (enclosed IS NULL OR
                       max(low_s) OVER (PARTITION BY enclosed) <= high_s) AS compatible
                FROM frames
            ), samples AS (
                SELECT t, count(val) > 0 AS present,
                       count(val) = count(*) AND min(val) = max(val) AND count(width) = count(*)
                       AND min(width) = max(width) AND bool_and(compatible) AS valid
                FROM reconciled GROUP BY t
            ), readiness AS (
                SELECT t, valid, min(t) FILTER (WHERE present) OVER () AS first_value_at,
                       lag(t) OVER (ORDER BY t) AS prev FROM samples
            ), legacy_start AS (
                -- M01 emitted on any station, but CNC planned time had to exceed 60s. Its first poll can lag by 1s.
                SELECT first_value_at FROM readiness
                WHERE w.startup AND t <= first_value_at AND first_value_at - w.a <= interval '90 seconds'
                GROUP BY first_value_at
                HAVING min(t) - w.a <= interval '15 seconds' AND count(*) IN (5, 6)
                   AND first_value_at - min(t) > interval '60 seconds'
                   AND max(prev) - min(t) <= CASE WHEN count(*) = 6 THEN interval '61 seconds' ELSE interval '60 seconds' END
                   AND bool_and(prev IS NULL OR (t - prev >= interval '15 seconds' AND t - prev < interval '30 seconds'))
            )
            SELECT max(t) AS last_at, count(*) FILTER (WHERE w.b - t < interval '45 seconds') > 0
                   AND bool_and(valid AND CASE WHEN w.startup AND t = first_value_at
                        THEN t - w.a <= interval '75 seconds' OR t IN (SELECT first_value_at FROM legacy_start)
                        ELSE t - coalesce(prev, w.a) < interval '45 seconds' END) AS complete
            FROM readiness WHERE NOT w.startup OR t >= coalesce(first_value_at, w.a + interval '75 seconds')
        ) status
    ), energy AS (
        SELECT sum(measured) AS measured, max(peak) AS peak, bool_and(complete) AS complete
        FROM windows w CROSS JOIN LATERAL (
            -- Keep each time-index scan ordered through duplicate checks and lag. OFFSET 0
            -- prevents the planner from copying the conversions into each aggregate.
            WITH readings AS (
                SELECT time AS t, ARRAY[
                    public.history_number(kwh_plant), public.history_number(kw_plant),
                    public.history_number(kw_cnc_op10), public.history_number(kw_cnc_op20),
                    public.history_number(kw_robot_transfer), public.history_number(kw_press_op40),
                    public.history_number(kw_conveyor_inspect), public.history_number(kw_robot_pack),
                    public.history_number(kw_compressor_001), public.history_number(kw_chiller_001),
                    public.history_number(kw_vfd_001),
                    CASE WHEN meter_epoch_ms ~ '^[1-9][0-9]{12}$' THEN
                        CASE WHEN meter_epoch_ms::bigint <= observed_ms THEN meter_epoch_ms::bigint END END
                ] AS frame_values
                FROM public.history_energy WHERE time >= w.a AND time < w.b
                OFFSET 0
            ), grouped AS (
                SELECT t, min(frame_values) AS v, min(frame_values) = max(frame_values) AS agreed
                FROM readings GROUP BY t
            ), frames AS (
                SELECT t, v[1]::numeric AS meter, v[2]::numeric AS demand, v[11] IS NOT NULL AS drive,
                       v[12] AS segment, agreed AND (0 <= ALL(v[1:10])) IS TRUE AND (v[11] IS NULL OR v[11] >= 0) AS valid
                FROM grouped
            ), deltas AS (
                SELECT *, meter - lag(meter) OVER frame AS delta, t - lag(t, 1, w.a) OVER frame AS elapsed,
                       segment IS NULL OR segment IS DISTINCT FROM lag(segment, 1, segment) OVER frame
                           OR drive IS DISTINCT FROM lag(drive, 1, drive) OVER frame AS switched,
                       lag(valid, 1, false) OVER frame AS prev_valid
                FROM frames WINDOW frame AS (ORDER BY t)
            )
            SELECT sum(delta) FILTER (WHERE valid AND prev_valid AND NOT switched AND delta >= 0
                                      AND elapsed < interval '45 seconds') AS measured,
                   max(demand) FILTER (WHERE valid) AS peak,
                   bool_and(valid AND drive AND NOT switched AND coalesce(delta >= 0, true)
                            AND elapsed < interval '45 seconds')
                   AND count(*) FILTER (WHERE w.b - t < interval '45 seconds' AND delta IS NOT NULL) > 0 AS complete
            FROM deltas
        ) totals
    ), factors AS (
        SELECT CASE WHEN hi IS NOT NULL THEN coalesce(scheduled, 0) END AS seconds,
               CASE WHEN hi IS NOT NULL THEN target END AS goal,
               CASE WHEN accepted > 0 AND caught_up THEN starts END AS receipts,
               CASE WHEN accepted > 0 AND caught_up THEN packed END AS finished,
               CASE WHEN accepted > 0 AND caught_up THEN rejected END AS rejects,
               CASE WHEN lost > 0 OR (covered AND uncertain IS NOT TRUE) THEN lost END AS loss,
               CASE WHEN covered AND uncertain IS NOT TRUE THEN (scheduled - lost) / nullif(scheduled, 0) END AS av,
               CASE WHEN covered AND uncertain IS NOT TRUE AND unresolved IS NOT TRUE AND accepted > 0 AND caught_up
                         AND 45 * (packed + rejected) <= scheduled - lost
                    THEN 45 * (packed + rejected) / nullif(scheduled - lost, 0) END AS perf,
               CASE WHEN caught_up AND unresolved IS NOT TRUE THEN packed / nullif(packed + rejected, 0) END AS q,
               seen, CASE WHEN seen IS NULL AND lo = anchor AND hi - anchor <= interval '75 seconds' THEN 'warming up'
                          WHEN hi IS NULL OR seen IS NULL THEN 'missing'
                          WHEN hi - seen >= interval '45 seconds' THEN 'stale'
                          WHEN NOT covered OR uncertain OR unresolved OR NOT caught_up THEN 'unknown'
                          WHEN accepted = 0 THEN 'awaiting order'
                          WHEN scheduled IS NULL THEN 'planned break'
                          WHEN 45 * (packed + rejected) > scheduled - lost THEN 'above ideal rate'
                          ELSE 'observed' END AS evidence
        FROM selection CROSS JOIN plan CROSS JOIN pieces CROSS JOIN timing CROSS JOIN line_status
    )
    SELECT seconds, goal, receipts, finished, rejects, loss, av, perf, q, av * perf * q,
           measured, peak, CASE WHEN complete THEN measured * 0.12 END,
           CASE WHEN complete AND q IS NOT NULL THEN measured * 0.12 / nullif(finished, 0) END,
           CASE WHEN peak IS NULL THEN 'unknown' WHEN complete THEN 'complete' ELSE 'partial' END,
           seen, evidence
    FROM factors CROSS JOIN energy
$$;

CREATE OR REPLACE FUNCTION public.ops_loss_estimate(p_run text, p_from timestamptz, p_to timestamptz, p_shift text)
RETURNS TABLE (estimate numeric, low numeric, high numeric, matched_windows integer, basis text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
    WITH cutoff AS (
        SELECT least(p_to, ended_at, statement_timestamp()) AS hi FROM public.ops_runs
        WHERE run_id = p_run AND p_from < p_to
    ), focus AS MATERIALIZED (
        SELECT s.* FROM cutoff CROSS JOIN LATERAL
            public.ops_shifts(p_run, greatest(p_from, hi - interval '48 hours'), hi, p_shift) s
        ORDER BY starts_at DESC LIMIT 1
    ), slices AS (
        SELECT 0 AS n, shift_name, starts_at AS a, ends_at AS b FROM focus
        UNION ALL
        SELECT n, shift_name, a, b FROM focus CROSS JOIN generate_series(1, 7) days(n)
        CROSS JOIN LATERAL (SELECT
            ((starts_at AT TIME ZONE 'America/Detroit') - n * interval '1 day') AT TIME ZONE 'America/Detroit' AS a,
            ((ends_at AT TIME ZONE 'America/Detroit') - n * interval '1 day') AT TIME ZONE 'America/Detroit' AS b
        ) prior
        WHERE b - a = ends_at - starts_at AND b <= starts_at
    ), comparable AS MATERIALIZED (
        SELECT s.n, m.good, m.downtime_s, m.planned_s, mix.recipe
        FROM slices s JOIN public.ops_runs r ON r.run_id = p_run AND s.a >= r.started_at
        CROSS JOIN LATERAL public.ops_windows(p_run, s.a, s.b, s.shift_name) w
        CROSS JOIN LATERAL public.ops_period(p_run, s.a, s.b, s.shift_name) m
        CROSS JOIN LATERAL (
            SELECT min(ARRAY[o.product, o.revision, o.material]) AS recipe
            FROM public.business_orders o JOIN public.business_acceptances x USING (order_id)
            JOIN (
                SELECT order_id FROM public.business_acceptances WHERE accepted_at >= s.a AND accepted_at < s.b
                UNION
                SELECT order_id FROM public.business_receipts WHERE occurred_at >= s.a AND occurred_at < s.b
            ) activity USING (order_id)
            CROSS JOIN LATERAL (
                SELECT count(*) AS finished, max(p.occurred_at) AS last_at
                FROM public.business_receipts p WHERE p.order_id = o.order_id
                  AND p.occurred_at >= x.accepted_at AND p.occurred_at < s.b
                  AND (p.station = 'robot-pack' OR p.disposition = 'scrap')
            ) terminal
            WHERE o.run_id = p_run AND x.accepted_at >= o.planned_at AND x.accepted_at < s.b
            HAVING count(DISTINCT (o.product, o.revision, o.material)) = 1
               AND w.planned <@ range_agg(tstzrange(x.accepted_at,
                   CASE WHEN terminal.finished >= o.quantity THEN terminal.last_at ELSE s.b END, '[)'))
        ) mix
        CROSS JOIN LATERAL (
            -- A receipt supports at most one ideal cycle on either side, independently of Edge cadence.
            SELECT range_agg(tstzrange(p.occurred_at - interval '45 seconds',
                                       p.occurred_at + interval '45 seconds', '[)')) AS spans
            FROM public.business_receipts p JOIN public.business_orders o USING (order_id)
            JOIN public.business_acceptances x USING (order_id)
            WHERE o.run_id = p_run AND x.accepted_at BETWEEN o.planned_at AND p.occurred_at
              AND p.occurred_at >= s.a AND p.occurred_at < s.b AND p.previous_state <> 'gap'
        ) receipts
        CROSS JOIN LATERAL (
            -- A later close can clip an earlier stop in ops_period, but cannot support an as-of estimate.
            SELECT coalesce(range_agg(tstzrange(d.clipped_start, d.clipped_end, '[)'))
                       FILTER (WHERE d.category = 'down_unplanned'), '{}'::tstzmultirange) AS spans
            FROM public.ops_downtime(p_run, s.a, s.b) d
            WHERE (d.area = 'Production' OR d.area IS NULL) AND (d.line = 'Line-1' OR d.line IS NULL)
            HAVING count(*) FILTER (WHERE d.category IS NULL OR d.status <> 'closed' OR d.uncertainty IS NOT NULL) = 0
        ) stops
        WHERE w.planned - stops.spans <@ receipts.spans
          AND m.state = 'observed' AND m.planned_s > 0 AND (m.started > 0 OR m.good + m.scrap > 0)
          AND (s.n = 0 OR (m.downtime_s = 0 AND m.good > 0 AND m.started > 0 AND NOT EXISTS (
              SELECT FROM public.kpi_line1_oee k WHERE k.time >= s.a AND k.time < s.b
                AND (k.line_availability IS NULL OR k.line_availability NOT IN (1, 1.000001)))))
    ), opportunities AS (
        SELECT f.downtime_s * c.good / c.planned_s AS parts
        FROM comparable f JOIN comparable c USING (recipe, planned_s) WHERE f.n = 0 AND c.n > 0
    )
    SELECT CASE WHEN count(*) >= 2 THEN avg(parts) END, CASE WHEN count(*) >= 2 THEN min(parts) END,
           CASE WHEN count(*) >= 2 THEN max(parts) END, count(*)::integer,
           CASE WHEN NOT EXISTS (SELECT FROM comparable WHERE n = 0) THEN 'Unknown: incomplete or mixed latest shift slice'
                WHEN count(*) < 2 THEN 'Unknown: need two healthy same-recipe slices in prior seven days'
                ELSE 'Opportunity only: unioned unplanned seconds × mean healthy good parts/planned second; observed range, same recipe and Detroit hours over prior seven days' END
    FROM opportunities
$$;

REVOKE ALL ON FUNCTION public.ops_loss_estimate(text,timestamptz,timestamptz,text),
    public.ops_windows(text,timestamptz,timestamptz,text),
    public.ops_shifts(text,timestamptz,timestamptz,text), public.ops_routes(text,timestamptz,timestamptz,text),
    public.ops_period(text,timestamptz,timestamptz,text) FROM PUBLIC, acme, acme_reader, detroit_business;
GRANT EXECUTE ON FUNCTION public.ops_loss_estimate(text,timestamptz,timestamptz,text),
    public.ops_shifts(text,timestamptz,timestamptz,text),
    public.ops_routes(text,timestamptz,timestamptz,text), public.ops_period(text,timestamptz,timestamptz,text)
    TO acme_reader;
COMMIT;

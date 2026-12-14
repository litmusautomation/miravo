\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, public;

-- M01 has no transition UUID. A recurrence has a new source start, even
-- when Edge reuses an event ID. Arrival order only breaks exact ties.
CREATE OR REPLACE VIEW public.ops_occurrences AS
WITH transitions AS (
    SELECT 'stop'::text AS stream, id, site, event_id, status, started_ms, ended_ms,
           duration_s IS NULL AND reason LIKE 'unobserved:%' AS unobserved,
           NULL::text AS root_asset, NULL::text AS root_signal
    FROM public.downtime_events
    UNION ALL
    SELECT 'incident', id, site, event_id, status, started_ms, ended_ms,
           duration_s IS NULL AND summary LIKE 'unobserved:%', root_asset, root_signal
    FROM public.correlation_events
), occurrences AS (
    SELECT stream, site, event_id, started_ms,
           min(id) FILTER (WHERE status = 'open') AS open_id,
           min(id) FILTER (WHERE status = 'closed') AS close_id,
           min(ended_ms) FILTER (WHERE status = 'closed'
               AND ended_ms BETWEEN started_ms AND 253402300799999) AS first_end_ms,
           max(ended_ms) FILTER (WHERE status = 'closed'
               AND ended_ms BETWEEN started_ms AND 253402300799999) AS latest_end_ms,
           count(DISTINCT (root_asset, root_signal)) FILTER (WHERE stream = 'incident') > 1
             OR count(DISTINCT ended_ms) FILTER (WHERE status = 'closed') > 1
             OR bool_or(status = 'closed' AND (ended_ms IS NULL OR ended_ms < started_ms
                                              OR ended_ms > 253402300799999)) AS invalid_end,
           bool_or(status = 'closed' AND unobserved) AS interrupted
    FROM transitions
    WHERE started_ms BETWEEN 0 AND 253402300799999
    GROUP BY stream, site, event_id, started_ms
)
SELECT stream, site, event_id, open_id, close_id, invalid_end OR interrupted AS invalid_close,
       to_timestamp(started_ms / 1000.0) AS started_at,
       CASE WHEN NOT invalid_end THEN to_timestamp(latest_end_ms / 1000.0) END AS ended_at,
       to_timestamp(latest_end_ms / 1000.0) AS overlap_end,
       to_timestamp(first_end_ms / 1000.0) AS first_close_at
FROM occurrences;

CREATE OR REPLACE VIEW public.downtime AS
SELECT d.event_id, d.status, d.site, d.area, d.line, d.station, d.category, d.reason,
       e.started_at, e.overlap_end AS ended_at,
       CASE WHEN NOT e.invalid_close THEN extract(epoch FROM e.ended_at - e.started_at)::double precision END AS duration_s
FROM public.ops_occurrences e
JOIN public.downtime_events d ON d.id = coalesce(e.close_id, e.open_id)
WHERE e.stream = 'stop' AND (NOT e.invalid_close OR e.overlap_end IS NOT NULL);

CREATE OR REPLACE VIEW public.correlations AS
SELECT c.event_id, c.status, c.site, c.root_asset, c.root_signal, c.root_value,
       c.affected_assets, c.summary, e.started_at, e.overlap_end AS ended_at,
       CASE WHEN NOT e.invalid_close THEN extract(epoch FROM e.ended_at - e.started_at)::double precision END AS duration_s,
       CASE WHEN NOT e.invalid_close AND e.ended_at IS NOT NULL THEN c.lost_parts END AS lost_parts
FROM public.ops_occurrences e
JOIN public.correlation_events c ON c.id = coalesce(e.close_id, e.open_id)
WHERE e.stream = 'incident' AND (NOT e.invalid_close OR e.overlap_end IS NOT NULL);

-- Equal anchors make assignment ambiguous. Keep the boundary but do not
-- assign its observations to either run. Pre-order events remain in M01.
CREATE OR REPLACE VIEW public.ops_runs AS
WITH boundaries AS (
    SELECT run_id, planned_at FROM public.business_requests
    UNION ALL
    SELECT run_id, planned_at FROM public.ops_orders
), anchors AS (
    SELECT run_id, min(planned_at) AS first_at FROM boundaries
    WHERE planned_at IS NOT NULL GROUP BY run_id
)
SELECT CASE WHEN count(*) = 1 THEN min(run_id) END AS run_id, first_at AS started_at,
       lead(first_at) OVER (ORDER BY first_at) AS ended_at
FROM anchors GROUP BY first_at;

CREATE OR REPLACE FUNCTION public.ops_event_window(p_run text, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (
    stream text, site text, event_id text, open_id bigint, close_id bigint,
    status text, started_at timestamptz, ended_at timestamptz,
    clipped_start timestamptz, clipped_end timestamptz, uncertainty text
) LANGUAGE sql STABLE STRICT AS $$
    WITH run AS (
        SELECT *, least(p_to, ended_at) AS cutoff FROM public.ops_runs WHERE run_id = p_run
    ), candidates AS (
        SELECT c.*, r.cutoff,
               CASE WHEN c.status = 'closed' AND c.ended_ms BETWEEN c.started_ms AND 253402300799999
                    THEN c.ended_ms END AS valid_end
        FROM public.correlation_events c CROSS JOIN run r
        WHERE c.site = 'Detroit' AND c.started_ms BETWEEN 0 AND 253402300799999
          AND c.started_ms >= extract(epoch FROM r.started_at) * 1000
          AND c.started_ms < extract(epoch FROM r.cutoff) * 1000
    ), transitions AS (
        SELECT *, valid_end IS NOT NULL AND valid_end < extract(epoch FROM cutoff) * 1000 AS visible_close
        FROM candidates
    ), incidents AS (
        SELECT site, event_id, started_ms,
               min(id) FILTER (WHERE status = 'open') AS open_id,
               min(id) FILTER (WHERE visible_close) AS close_id,
               min(valid_end) FILTER (WHERE visible_close) AS first_ms,
               max(valid_end) FILTER (WHERE visible_close) AS last_ms,
               -- Without an open, keep disputed overlap visible as unknown, never as proof of recovery.
               max(valid_end) AS possible_end,
               count(DISTINCT (root_asset, root_signal)) FILTER (WHERE status = 'open' OR visible_close) > 1 AS mixed_roots,
               -- Receipt can dispute recovery, but cannot timestamp a measurement.
               bool_or(status = 'closed' AND valid_end IS NULL AND inserted_at < cutoff)
                 OR count(DISTINCT valid_end) FILTER (WHERE visible_close) > 1 AS disputed,
               bool_or(visible_close AND duration_s IS NULL AND summary LIKE 'unobserved:%') AS interrupted
        FROM transitions GROUP BY site, event_id, started_ms
        HAVING bool_or(status = 'open' OR visible_close)
    ), events AS (
        SELECT *, false AS mixed_roots FROM public.ops_occurrences WHERE stream = 'stop'
        UNION ALL
        SELECT 'incident', site, event_id, open_id, close_id, disputed OR interrupted OR mixed_roots,
               to_timestamp(started_ms / 1000.0),
               CASE WHEN NOT disputed AND NOT mixed_roots
                          AND (open_id IS NOT NULL OR last_ms > extract(epoch FROM p_from) * 1000)
                    THEN to_timestamp(last_ms / 1000.0) END,
               to_timestamp((CASE WHEN open_id IS NULL THEN possible_end ELSE last_ms END) / 1000.0),
               to_timestamp(first_ms / 1000.0), mixed_roots
        FROM incidents
    ), scoped AS (
        SELECT e.*, greatest(p_from, e.started_at) AS lo, r.cutoff AS hi,
               r.ended_at AS run_end,
               e.ended_at < r.cutoff AS recovered,
               -- Stop spans intersect shift boundaries; incident evidence is as of the cutoff.
               NOT e.invalid_close AND e.ended_at IS NOT NULL
                 AND (e.stream = 'stop' OR e.ended_at < p_to)
                 AND (r.ended_at IS NULL OR e.ended_at < r.ended_at) AS confirmed
        FROM run r JOIN events e
          ON e.started_at >= r.started_at AND (r.ended_at IS NULL OR e.started_at < r.ended_at)
        WHERE e.started_at < p_to AND e.site = 'Detroit'
    )
    SELECT s.stream, s.site, s.event_id, s.open_id,
           CASE WHEN recovered OR s.open_id IS NULL THEN s.close_id END,
           CASE WHEN recovered AND confirmed THEN 'closed'
                WHEN s.mixed_roots OR s.open_id IS NULL OR run_end <= p_to THEN 'unknown'
                WHEN (s.close_id IS NULL AND NOT s.invalid_close) OR s.first_close_at >= hi THEN 'open'
                ELSE 'unknown' END,
           s.started_at, CASE WHEN recovered THEN s.ended_at END,
           lo, CASE WHEN confirmed THEN least(s.ended_at, hi) END,
           CASE WHEN s.mixed_roots THEN 'conflicting root identity'
                WHEN recovered AND s.invalid_close THEN 'interrupted observation'
                WHEN s.invalid_close AND (s.first_close_at IS NULL OR s.first_close_at < hi)
                  THEN 'invalid or conflicting close'
                WHEN NOT confirmed AND run_end <= p_to THEN 'interrupted run'
                WHEN NOT confirmed THEN 'unconfirmed duration'
                WHEN s.open_id IS NULL THEN 'missing open' END
    FROM scoped s
    WHERE lo < hi AND (s.overlap_end IS NULL OR s.overlap_end > lo)
$$;

CREATE OR REPLACE FUNCTION public.ops_downtime(p_run text, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (
    run_id text, site text, event_id text, status text, area text, line text, station text,
    category text, reason text, started_at timestamptz, ended_at timestamptz,
    clipped_start timestamptz, clipped_end timestamptz, duration_s double precision, uncertainty text
) LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
    SELECT p_run, w.site, w.event_id, w.status, d.area, d.line, d.station, d.category,
           CASE WHEN w.open_id IS NOT NULL OR w.ended_at IS NOT NULL OR w.clipped_end IS NOT NULL
                THEN d.reason END,
           w.started_at, w.ended_at, w.clipped_start, w.clipped_end,
           extract(epoch FROM w.clipped_end - w.clipped_start)::double precision, w.uncertainty
    FROM public.ops_event_window(p_run, p_from, p_to) w
    JOIN public.downtime_events d ON d.id = coalesce(w.close_id, w.open_id)
    WHERE w.stream = 'stop'
$$;

CREATE OR REPLACE FUNCTION public.ops_incidents(p_run text, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (
    run_id text, site text, event_id text, status text, root_asset text, root_signal text,
    root_value double precision, affected_assets text, summary text, started_at timestamptz,
    ended_at timestamptz, duration_s double precision, estimated_lost_parts integer, uncertainty text
) LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
    SELECT p_run, w.site, w.event_id, w.status, c.root_asset, c.root_signal, c.root_value,
           c.affected_assets, c.summary, w.started_at, w.ended_at,
           extract(epoch FROM w.clipped_end - w.clipped_start)::double precision,
           CASE WHEN w.status = 'closed' AND w.started_at >= p_from THEN c.lost_parts END,
           concat_ws('; ', 'correlation only', w.uncertainty)
    FROM public.ops_event_window(p_run, p_from, p_to) w
    JOIN public.correlation_events c ON c.id = coalesce(w.close_id, w.open_id)
    WHERE w.stream = 'incident'
$$;

CREATE OR REPLACE FUNCTION public.ops_line_loss(p_run text, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (run_id text, site text, area text, line text, duration_s double precision)
LANGUAGE sql STABLE STRICT SET search_path = pg_catalog AS $$
    WITH losses AS (
        SELECT d.site, d.area, d.line, range_agg(tstzrange(d.clipped_start, d.clipped_end, '[)')) AS spans
        FROM public.ops_downtime(p_run, p_from, p_to) d
        WHERE d.category = 'down_unplanned' AND d.clipped_end IS NOT NULL
        GROUP BY d.site, d.area, d.line
    )
    SELECT p_run, l.site, l.area, l.line,
           sum(extract(epoch FROM upper(span) - lower(span)))::double precision
    FROM losses l CROSS JOIN LATERAL unnest(l.spans) AS u(span)
    GROUP BY l.site, l.area, l.line
$$;

REVOKE ALL ON public.ops_occurrences, public.ops_runs, public.downtime, public.correlations
    FROM PUBLIC, acme, acme_reader, detroit_business;
GRANT SELECT ON public.ops_runs, public.downtime, public.correlations TO acme_reader;
REVOKE ALL ON FUNCTION public.ops_event_window(text, timestamptz, timestamptz),
    public.ops_downtime(text, timestamptz, timestamptz),
    public.ops_incidents(text, timestamptz, timestamptz),
    public.ops_line_loss(text, timestamptz, timestamptz)
    FROM PUBLIC, acme, acme_reader, detroit_business;
GRANT EXECUTE ON FUNCTION public.ops_downtime(text, timestamptz, timestamptz),
    public.ops_incidents(text, timestamptz, timestamptz),
    public.ops_line_loss(text, timestamptz, timestamptz) TO acme_reader;
COMMIT;

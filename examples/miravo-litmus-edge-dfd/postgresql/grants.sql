WITH required(relation, kind, columns) AS (
  VALUES
    ('public.business_cursor'::regclass, 'r', ARRAY['receipts_through timestamp with time zone']),
    (to_regclass('public.ops_requests'), 'v', ARRAY[
      'run_id text', 'order_id text', 'product text', 'quantity bigint', 'planned_at timestamp with time zone']),
    ('public.ops_quality_audits'::regclass, 'v', ARRAY[
      'run_id text', 'order_id text', 'serial_id text', 'audit_id text', 'measured_mm numeric',
      'lower_mm numeric', 'upper_mm numeric', 'inspected_at timestamp with time zone',
      'measured_at timestamp with time zone', 'recorded_at timestamp with time zone', 'escaped boolean']),
    ('public.downtime_events'::regclass, 'r', ARRAY[
      'id bigint', 'inserted_at timestamp with time zone', 'event_id text', 'status text',
      'site text', 'area text', 'line text', 'station text', 'category text', 'reason text',
      'started_ms bigint', 'ended_ms bigint', 'duration_s double precision']),
    ('public.correlation_events'::regclass, 'r', ARRAY[
      'id bigint', 'inserted_at timestamp with time zone', 'event_id text', 'status text',
      'site text', 'root_asset text', 'root_signal text', 'root_value double precision',
      'affected_assets text', 'summary text', 'started_ms bigint', 'ended_ms bigint',
      'duration_s double precision', 'lost_parts integer']),
    ('public.downtime'::regclass, 'v', ARRAY[
      'event_id text', 'status text', 'site text', 'area text', 'line text', 'station text',
      'category text', 'reason text', 'started_at timestamp with time zone',
      'ended_at timestamp with time zone', 'duration_s double precision']),
    ('public.correlations'::regclass, 'v', ARRAY[
      'event_id text', 'status text', 'site text', 'root_asset text', 'root_signal text',
      'root_value double precision', 'affected_assets text', 'summary text',
      'started_at timestamp with time zone', 'ended_at timestamp with time zone',
      'duration_s double precision', 'lost_parts integer'])
), functions(signature, readable) AS (
  VALUES ('ops_downtime(text,timestamptz,timestamptz)', true),
         ('ops_incidents(text,timestamptz,timestamptz)', true),
         ('ops_line_loss(text,timestamptz,timestamptz)', true),
         ('ops_shifts(text,timestamptz,timestamptz,text)', true),
         ('ops_routes(text,timestamptz,timestamptz,text)', true),
         ('ops_period(text,timestamptz,timestamptz,text)', true),
         ('ops_loss_estimate(text,timestamptz,timestamptz,text)', true),
         ('history_number(text)', true),
         ('ops_event_window(text,timestamptz,timestamptz)', false),
         ('ops_windows(text,timestamptz,timestamptz,text)', false),
         ('verify_quality_audit()', false),
         ('expire_history()', false)
), business(name, access) AS (
  VALUES ('business_cursor', 'update'), ('business_stock', 'read'),
         ('business_requests', 'append'), ('business_orders', 'append'),
         ('business_releases', 'private'), ('ops_occurrences', 'private'),
         ('business_acceptances', 'append'), ('business_receipts', 'append'),
         ('business_quality_audits', 'append'), ('ops_quality_audits', 'reader'), ('ops_containment', 'reader'),
         ('business_proposals', 'append'), ('correlation_events', 'read'),
         ('ops_inventory', 'shared'), ('ops_requests', 'reader'), ('ops_orders', 'reader'), ('ops_parts', 'reader'),
         ('ops_service', 'reader'), ('ops_business_audit', 'reader'), ('ops_runs', 'reader')
)
SELECT pg_get_userbyid(datdba) = 'detroit_owner'
  AND EXISTS (SELECT FROM pg_trigger WHERE tgrelid = 'public.business_quality_audits'::regclass
              AND tgfoid = 'public.verify_quality_audit()'::regprocedure AND tgenabled IN ('O','A'))
  AND (SELECT bool_and(
         p.oid IS NOT NULL AND p.proowner = datdba
         AND has_function_privilege('acme_reader', p.oid, 'EXECUTE') = f.readable
         AND NOT has_function_privilege('acme', p.oid, 'EXECUTE')
         AND NOT has_function_privilege('detroit_business', p.oid, 'EXECUTE'))
       FROM functions f LEFT JOIN pg_proc p ON p.oid = to_regprocedure('public.' || f.signature))
  AND (SELECT bool_and(c.relkind::text = r.kind AND r.columns <@ ARRAY(
         SELECT a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
         FROM pg_attribute a
         WHERE a.attrelid = r.relation AND a.attnum > 0 AND NOT a.attisdropped
       )) FROM required r JOIN pg_class c ON c.oid = r.relation)
  AND (SELECT count(*) = 3 FROM pg_roles
       WHERE rolname IN ('acme', 'acme_reader', 'detroit_business') AND rolcanlogin
         AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
         AND NOT has_database_privilege(rolname, current_database(), 'CREATE,TEMP')
         AND has_schema_privilege(rolname, 'public', 'USAGE')
         AND NOT has_schema_privilege(rolname, 'public', 'CREATE'))
  AND (SELECT bool_and(
         c.oid IS NOT NULL AND c.relowner = datdba
         AND (b.name <> 'ops_requests' OR c.relnatts = 5)
         AND c.relkind::text = CASE WHEN b.access IN ('reader', 'shared', 'private') THEN 'v' ELSE 'r' END
         AND CASE WHEN b.access IN ('reader', 'shared') THEN has_table_privilege('acme_reader', c.oid, 'SELECT')
                  ELSE NOT has_any_column_privilege('acme_reader', c.oid, 'SELECT') END
         AND NOT has_any_column_privilege('acme_reader', c.oid, 'INSERT,UPDATE,REFERENCES')
         AND NOT has_table_privilege('acme_reader', c.oid, 'DELETE,TRUNCATE,TRIGGER')
         AND (b.name = 'correlation_events' OR (
           NOT has_any_column_privilege('acme', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
           AND NOT has_table_privilege('acme', c.oid, 'DELETE,TRUNCATE,TRIGGER')))
         AND (b.access IN ('reader', 'private') OR has_table_privilege('detroit_business', c.oid, 'SELECT'))
         AND (b.access <> 'append' OR has_table_privilege('detroit_business', c.oid, 'INSERT'))
         AND (b.access <> 'update' OR has_table_privilege('detroit_business', c.oid, 'UPDATE')))
       FROM business b LEFT JOIN pg_class c ON c.oid = to_regclass('public.' || b.name))
  AND NOT EXISTS (
       SELECT FROM pg_class c LEFT JOIN business b ON c.relname = b.name
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','v','p') AND (
         has_table_privilege('detroit_business', c.oid, 'DELETE,TRUNCATE,TRIGGER')
         OR has_any_column_privilege('detroit_business', c.oid, 'REFERENCES')
         OR (coalesce(b.access,'reader') IN ('reader', 'private') AND has_any_column_privilege('detroit_business', c.oid, 'SELECT'))
         OR (b.access IS DISTINCT FROM 'append' AND has_any_column_privilege('detroit_business', c.oid, 'INSERT'))
         OR (b.access IS DISTINCT FROM 'update' AND has_any_column_privilege('detroit_business', c.oid, 'UPDATE'))))
  AND (SELECT bool_and(
         has_table_privilege('acme', tbl, 'SELECT')
         AND has_table_privilege('acme', tbl, 'INSERT')
         AND NOT has_table_privilege('acme', tbl, 'DELETE,TRUNCATE,TRIGGER')
         AND NOT has_any_column_privilege('acme', tbl, 'UPDATE,REFERENCES')
         AND NOT has_table_privilege('acme_reader', tbl, 'DELETE,TRUNCATE,TRIGGER')
         AND NOT has_any_column_privilege('acme_reader', tbl, 'SELECT,INSERT,UPDATE,REFERENCES')
         AND has_sequence_privilege('acme', seq, 'USAGE')
         AND NOT has_sequence_privilege('acme', seq, 'SELECT,UPDATE')
         AND NOT has_sequence_privilege('acme_reader', seq, 'USAGE,SELECT,UPDATE')
         AND has_table_privilege('acme_reader', projection, 'SELECT')
         AND NOT has_table_privilege('acme_reader', projection, 'DELETE,TRUNCATE,TRIGGER')
         AND NOT has_any_column_privilege('acme_reader', projection, 'INSERT,UPDATE,REFERENCES')
         AND NOT has_table_privilege('acme', projection, 'DELETE,TRUNCATE,TRIGGER')
         AND NOT has_any_column_privilege('acme', projection, 'SELECT,INSERT,UPDATE,REFERENCES'))
       FROM (VALUES ('public.downtime_events', 'public.downtime_events_id_seq', 'public.downtime'),
                    ('public.correlation_events', 'public.correlation_events_id_seq', 'public.correlations'))
         AS events(tbl, seq, projection))
FROM pg_database WHERE datname = current_database();

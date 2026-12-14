WITH required(relation, kind, columns) AS (
  VALUES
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
)
SELECT pg_get_userbyid(datdba) = 'detroit_owner'
  AND (SELECT bool_and(c.relkind::text = r.kind AND r.columns <@ ARRAY(
         SELECT a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
         FROM pg_attribute a
         WHERE a.attrelid = r.relation AND a.attnum > 0 AND NOT a.attisdropped
       )) FROM required r JOIN pg_class c ON c.oid = r.relation)
  AND (SELECT count(*) = 2 FROM pg_roles
       WHERE rolname IN ('acme', 'acme_reader') AND rolcanlogin
         AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
         AND NOT has_database_privilege(rolname, current_database(), 'CREATE,TEMP')
         AND has_schema_privilege(rolname, 'public', 'USAGE')
         AND NOT has_schema_privilege(rolname, 'public', 'CREATE'))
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

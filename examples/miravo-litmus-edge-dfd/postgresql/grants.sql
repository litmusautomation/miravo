SELECT pg_get_userbyid(datdba) = 'detroit_owner'
  AND (SELECT count(*) = 2 FROM pg_roles
       WHERE rolname IN ('acme', 'acme_reader') AND rolcanlogin
         AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
         AND NOT has_database_privilege(rolname, current_database(), 'CREATE,TEMP')
         AND has_schema_privilege(rolname, 'public', 'USAGE')
         AND NOT has_schema_privilege(rolname, 'public', 'CREATE'))
  AND (SELECT bool_and(
         has_table_privilege('acme', tbl, 'SELECT')
         AND has_table_privilege('acme', tbl, 'INSERT')
         AND NOT has_table_privilege('acme', tbl, 'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         AND NOT has_table_privilege('acme_reader', tbl, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         AND has_sequence_privilege('acme', seq, 'USAGE')
         AND NOT has_sequence_privilege('acme', seq, 'SELECT,UPDATE')
         AND NOT has_sequence_privilege('acme_reader', seq, 'USAGE,SELECT,UPDATE')
         AND has_table_privilege('acme_reader', projection, 'SELECT')
         AND NOT has_table_privilege('acme_reader', projection, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         AND NOT has_table_privilege('acme', projection, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
       FROM (VALUES ('public.downtime_events', 'public.downtime_events_id_seq', 'public.downtime'),
                    ('public.correlation_events', 'public.correlation_events_id_seq', 'public.correlations'))
         AS events(tbl, seq, projection))
FROM pg_database WHERE datname = current_database();

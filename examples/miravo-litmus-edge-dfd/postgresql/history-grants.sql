WITH streams(name, sensor) AS (
  VALUES ('line1_oee', false), ('energy', false), ('asset_health', false),
         ('predictive', false), ('anomaly', false), ('bearing_temp', true),
         ('vibration_x', true), ('vibration_y', true), ('vibration_z', true),
         ('header_pressure', true), ('discharge_flow', true), ('motor_current', true),
         ('supply_temp', true), ('supply_target', true)
), routes AS (
  SELECT sensor, to_regclass('public.history_' || name) AS input,
         to_regclass(CASE WHEN sensor THEN 'public.sensor_history' ELSE 'public.kpi_' || name END) AS projection
  FROM streams
)
SELECT bool_and(
  input IS NOT NULL AND projection IS NOT NULL
  AND has_table_privilege('acme', input, 'INSERT')
  AND has_table_privilege('acme', input, 'SELECT')
  AND NOT has_table_privilege('acme', input, 'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  AND NOT has_table_privilege('acme_reader', input, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  AND has_table_privilege('acme_reader', projection, 'SELECT')
  AND NOT has_table_privilege('acme_reader', projection, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  AND EXISTS (SELECT FROM pg_attribute WHERE attrelid = input AND attname = 'observed_ms' AND atttypid = 'bigint'::regtype)
  AND EXISTS (SELECT FROM pg_attribute WHERE attrelid = projection AND attname = 'time' AND atttypid = 'timestamptz'::regtype)
  AND (NOT sensor OR EXISTS (SELECT FROM pg_attribute WHERE attrelid = input AND attname = 'value' AND atttypid = 'text'::regtype))
) FROM routes;

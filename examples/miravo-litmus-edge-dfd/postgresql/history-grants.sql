WITH kpis(name, fields, label) AS (
  VALUES
    ('line1_oee', ARRAY[
      'line_oee', 'line_availability', 'line_performance', 'line_quality',
      'good_parts', 'scrap_parts', 'parts_per_hour', 'cnc_op10_availability',
      'cnc_op20_availability', 'robot_transfer_availability', 'press_op40_availability',
      'conveyor_inspect_availability', 'robot_pack_availability'], NULL),
    ('energy', ARRAY[
      'kw_plant', 'kw_production', 'kw_utilities', 'kwh_plant', 'kwh_production',
      'kwh_utilities', 'kwh_per_good_part', 'kw_cnc_op10', 'kw_cnc_op20',
      'kw_robot_transfer', 'kw_press_op40', 'kw_conveyor_inspect', 'kw_robot_pack',
      'kw_compressor_001', 'kw_chiller_001', 'kw_vfd_001', 'meter_epoch_ms'], NULL),
    ('asset_health', ARRAY[
      'health_min', 'health_cnc_op10', 'health_cnc_op20', 'health_press_op40',
      'health_conveyor_inspect', 'health_compressor_001', 'health_pump_coolant',
      'health_chiller_001'], 'worst_asset'),
    ('predictive', ARRAY[
      'cnc_op10_vibration_rms', 'cnc_op10_tool_wear_pct', 'cnc_op10_vibration_trend_per_h',
      'cnc_op10_bearing_hours_to_limit', 'cnc_op10_tool_hours_to_change',
      'cnc_op20_vibration_rms', 'cnc_op20_tool_wear_pct', 'cnc_op20_vibration_trend_per_h',
      'cnc_op20_bearing_hours_to_limit', 'cnc_op20_tool_hours_to_change'], NULL),
    ('anomaly', ARRAY['value', 'moving_average', 'upper_limit', 'lower_limit', 'anomaly'], 'source')
), streams AS (
  SELECT *, false AS sensor FROM kpis
  UNION ALL
  SELECT name, ARRAY['value'], NULL, true FROM unnest(ARRAY[
    'bearing_temp', 'vibration_x', 'vibration_y', 'vibration_z', 'header_pressure',
    'discharge_flow', 'motor_current', 'supply_temp', 'supply_target']) AS name
), required(relation, kind, columns) AS (
  SELECT to_regclass('public.history_' || name), 'r',
         ARRAY['observed_ms bigint', 'time timestamp with time zone'] ||
         ARRAY(SELECT field || ' text' FROM unnest(fields) AS field) ||
         CASE WHEN name = 'line1_oee' THEN ARRAY['window_min text'] ELSE ARRAY[]::text[] END ||
         CASE WHEN label IS NULL THEN ARRAY[]::text[] ELSE ARRAY[label || ' text'] END
  FROM streams
  UNION ALL
  SELECT to_regclass('public.kpi_' || name), 'v',
         ARRAY['time timestamp with time zone'] ||
         ARRAY(SELECT field || ' double precision' FROM unnest(fields) AS field) ||
         CASE WHEN label IS NULL THEN ARRAY[]::text[] ELSE ARRAY[label || ' text'] END
  FROM streams WHERE NOT sensor
  UNION ALL
  SELECT to_regclass('public.sensor_history'), 'v',
         ARRAY['time timestamp with time zone', 'asset text', 'tag text', 'value double precision']
)
SELECT has_function_privilege('acme_reader', to_regprocedure('public.history_number(text)'), 'EXECUTE') IS TRUE
AND bool_and(
  c.oid IS NOT NULL AND c.relkind::text = r.kind
  AND r.columns <@ ARRAY(
    SELECT a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
    FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  )
  AND NOT has_table_privilege('acme', c.oid, 'DELETE,TRUNCATE,TRIGGER')
  AND NOT has_table_privilege('acme_reader', c.oid, 'DELETE,TRUNCATE,TRIGGER')
  AND NOT has_any_column_privilege('acme', c.oid, 'UPDATE,REFERENCES')
  AND NOT has_any_column_privilege('acme_reader', c.oid, 'INSERT,UPDATE,REFERENCES')
  AND CASE WHEN r.kind = 'r' THEN
    has_table_privilege('acme', c.oid, 'SELECT')
    AND has_table_privilege('acme', c.oid, 'INSERT')
    AND NOT has_any_column_privilege('acme_reader', c.oid, 'SELECT')
  ELSE
    has_table_privilege('acme_reader', c.oid, 'SELECT')
    AND NOT has_any_column_privilege('acme', c.oid, 'SELECT,INSERT')
  END
) FROM required r LEFT JOIN pg_class c ON c.oid = r.relation;

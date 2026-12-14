\set ON_ERROR_STOP on
BEGIN;

-- At 1 Hz for nine aliases and six anomaly chains plus 1/15 + 1/15 +
-- 1/10 + 1/30 KPI rows/s, plan for 1.32M rows/day (9.23M/week).
-- OP10 can publish every 500 ms; at 2 Hz for its four aliases add 346k/day.
-- Purge in bounded batches as writes arrive.
CREATE FUNCTION expire_history() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    EXECUTE format('DELETE FROM public.%1$I WHERE ctid = ANY (ARRAY(
        SELECT ctid FROM public.%1$I WHERE time < now() - interval ''7 days''
        ORDER BY time LIMIT 500))', TG_TABLE_NAME);
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION expire_history() FROM PUBLIC;

-- The provider renders templates as strings. An absent forecast or KPI may
-- arrive as an empty string or a template placeholder, never a measured zero.
CREATE FUNCTION history_number(raw text) RETURNS double precision
LANGUAGE sql STRICT PARALLEL SAFE AS $$
    SELECT CASE WHEN raw ~ '^[+-]?[0-9]' AND pg_input_is_valid(raw, 'double precision')
                THEN raw::double precision END
$$;
REVOKE ALL ON FUNCTION history_number(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION history_number(text) TO acme_reader;

CREATE FUNCTION pg_temp.history_stream(stream text, columns text[], label text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    target text := 'history_' || stream;
    projection text := 'kpi_' || stream;
    definitions text;
    selection text;
BEGIN
    SELECT string_agg(format('%I text', col), ', '),
           string_agg(format('history_number(%I) AS %I', col, col), ', ')
    INTO definitions, selection FROM unnest(columns) AS col;
    IF label IS NOT NULL THEN
        definitions := definitions || format(', %I text NOT NULL', label);
        selection := selection || format(', %I', label);
    END IF;
    EXECUTE format('CREATE TABLE %I (
        observed_ms bigint NOT NULL CHECK (observed_ms BETWEEN 1000000000000 AND 9999999999999),
        time timestamptz GENERATED ALWAYS AS (to_timestamp(observed_ms / 1000.0)) STORED,
        %s)', target, definitions);
    EXECUTE format('CREATE INDEX ON %I (time)', target);
    EXECUTE format('CREATE TRIGGER expire AFTER INSERT ON %I
                    FOR EACH STATEMENT EXECUTE FUNCTION expire_history()', target);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO acme', target);
    IF columns <> ARRAY['value'] THEN
        EXECUTE format('CREATE VIEW %I AS SELECT time, %s FROM %I', projection, selection, target);
        EXECUTE format('GRANT SELECT ON %I TO acme_reader', projection);
    END IF;
END;
$$;

SELECT pg_temp.history_stream('line1_oee', ARRAY[
    'line_oee', 'line_availability', 'line_performance', 'line_quality',
    'good_parts', 'scrap_parts', 'parts_per_hour', 'cnc_op10_availability',
    'cnc_op20_availability', 'robot_transfer_availability', 'press_op40_availability',
    'conveyor_inspect_availability', 'robot_pack_availability']);
ALTER TABLE history_line1_oee ADD COLUMN window_min text;
SELECT pg_temp.history_stream('energy', ARRAY[
    'kw_plant', 'kw_production', 'kw_utilities', 'kwh_plant', 'kwh_production',
    'kwh_utilities', 'kwh_per_good_part', 'kw_cnc_op10', 'kw_cnc_op20',
    'kw_robot_transfer', 'kw_press_op40', 'kw_conveyor_inspect', 'kw_robot_pack',
    'kw_compressor_001', 'kw_chiller_001', 'kw_vfd_001', 'meter_epoch_ms']);
SELECT pg_temp.history_stream('asset_health', ARRAY[
    'health_min', 'health_cnc_op10', 'health_cnc_op20', 'health_press_op40',
    'health_conveyor_inspect', 'health_compressor_001', 'health_pump_coolant',
    'health_chiller_001'], 'worst_asset');
SELECT pg_temp.history_stream('predictive', ARRAY[
    'cnc_op10_vibration_rms', 'cnc_op10_tool_wear_pct', 'cnc_op10_vibration_trend_per_h',
    'cnc_op10_bearing_hours_to_limit', 'cnc_op10_tool_hours_to_change',
    'cnc_op20_vibration_rms', 'cnc_op20_tool_wear_pct', 'cnc_op20_vibration_trend_per_h',
    'cnc_op20_bearing_hours_to_limit', 'cnc_op20_tool_hours_to_change']);
SELECT pg_temp.history_stream('anomaly', ARRAY[
    'value', 'moving_average', 'upper_limit', 'lower_limit', 'anomaly'], 'source');

SELECT pg_temp.history_stream(tag, ARRAY['value']) FROM unnest(ARRAY[
    'bearing_temp', 'vibration_x', 'vibration_y', 'vibration_z', 'header_pressure',
    'discharge_flow', 'motor_current', 'supply_temp', 'supply_target']) AS tag;

CREATE VIEW sensor_history AS
SELECT time, asset, tag, history_number(value) AS value FROM (
    SELECT time, 'cnc-op10' AS asset, 'bearing_temp' AS tag, value FROM history_bearing_temp
    UNION ALL SELECT time, 'cnc-op10', 'vibration_x', value FROM history_vibration_x
    UNION ALL SELECT time, 'cnc-op10', 'vibration_y', value FROM history_vibration_y
    UNION ALL SELECT time, 'cnc-op10', 'vibration_z', value FROM history_vibration_z
    UNION ALL SELECT time, 'compressor-001', 'header_pressure', value FROM history_header_pressure
    UNION ALL SELECT time, 'compressor-001', 'discharge_flow', value FROM history_discharge_flow
    UNION ALL SELECT time, 'compressor-001', 'motor_current', value FROM history_motor_current
    UNION ALL SELECT time, 'chiller-001', 'supply_temp', value FROM history_supply_temp
    UNION ALL SELECT time, 'chiller-001', 'supply_target', value FROM history_supply_target
) AS readings;
GRANT SELECT ON sensor_history TO acme_reader;
COMMIT;

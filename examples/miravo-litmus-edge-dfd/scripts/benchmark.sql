\set ON_ERROR_STOP on
\getenv business_password BUSINESS_PASSWORD
SELECT current_database() = 'acme' AND current_user = 'detroit_owner'
   AND current_setting('server_version_num')::int / 10000 = 16
   AND :'marker' ~ '^[0-9a-f-]{36}$' AND current_setting('benchmark.marker', true) = :'marker'
   AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema')
   AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname IN ('acme','acme_reader','detroit_business'))
   AND :hours IN (1,720) AND :stride BETWEEN 1 AND 3600 AS disposable \gset
\if :disposable
\else
DO $$ BEGIN RAISE EXCEPTION 'Use benchmark.sh with a new, empty, marked PostgreSQL 16 container.'; END $$;
\endif
\i /schema/init.sql
\i /schema/history.sql
\i /schema/business.sql
\i /schema/operations.sql
\i /schema/metrics.sql

BEGIN;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL statement_timeout = '20min';
SELECT (extract(epoch FROM :'anchor'::timestamptz)*1000)::bigint AS epoch_ms, :hours*3600-1 AS last_s \gset

-- The live seven-day retention trigger would truncate the synthetic 30-day window.
SELECT format('ALTER TABLE %s DISABLE TRIGGER expire',tgrelid::regclass)
FROM pg_trigger WHERE tgname = 'expire' \gexec
SELECT format('INSERT INTO history_%I (observed_ms,value)
               SELECT %s + s::bigint*1000, (%s + (s %% 60)/100.0)::text FROM generate_series(0,%s,%s) s',
              tag,:epoch_ms,base,:last_s,:stride)
FROM (VALUES ('bearing_temp',50), ('vibration_x',1), ('vibration_y',2), ('vibration_z',1),
             ('header_pressure',6), ('discharge_flow',40), ('motor_current',15),
             ('supply_temp',10), ('supply_target',10)) aliases(tag,base) \gexec
INSERT INTO history_anomaly (observed_ms,value,moving_average,upper_limit,lower_limit,anomaly,source)
SELECT :epoch_ms + s::bigint*1000, CASE WHEN s%600=0 THEN '5' ELSE '2' END,
       '2','4','0',(s%600=0)::int::text,source
FROM generate_series(0,:last_s,:stride) s CROSS JOIN unnest(ARRAY[
    'cnc-op10/vibration_rms','cnc-op20/vibration_rms','compressor-001/vibration',
    'pump-coolant/vibration_radial','chiller-001/supply_temp','press-op40/oil_temperature']) source;
INSERT INTO history_asset_health (observed_ms,health_min,health_cnc_op10,health_cnc_op20,health_press_op40,
    health_conveyor_inspect,health_compressor_001,health_pump_coolant,health_chiller_001,worst_asset)
SELECT :epoch_ms+s::bigint*1000,'80','80','90','90','90','90','90','90','cnc-op10'
FROM generate_series(0,:last_s,10) s;
INSERT INTO history_predictive (observed_ms,cnc_op10_vibration_rms,cnc_op10_tool_wear_pct,
    cnc_op10_vibration_trend_per_h,cnc_op10_bearing_hours_to_limit,cnc_op10_tool_hours_to_change,
    cnc_op20_vibration_rms,cnc_op20_tool_wear_pct,cnc_op20_vibration_trend_per_h,
    cnc_op20_bearing_hours_to_limit,cnc_op20_tool_hours_to_change)
SELECT :epoch_ms+s::bigint*1000,'2',(s%3600/45)::text,'0.1',NULL,NULL,'2','20','0.1',NULL,NULL
FROM generate_series(0,:last_s,30) s;

INSERT INTO business_orders
SELECT h+1, :'run', 'synthetic-order-'||h, h+1,
       CASE WHEN h%2=0 THEN 'DET-A' ELSE 'DET-B' END, CASE WHEN h%2=0 THEN 'A1' ELSE 'B1' END,
       CASE WHEN h%2=0 THEN '4140' ELSE '4340' END, CASE WHEN h%8=4 THEN 35 ELSE 50 END,
       :'anchor'::timestamptz + h*interval '1 hour', :'anchor'::timestamptz + h*interval '1 hour'
FROM generate_series(0,:hours-1) h;
INSERT INTO business_requests SELECT request_seq,run_id,order_id,product,quantity,planned_at FROM business_orders;
INSERT INTO business_acceptances SELECT order_id,planned_at+interval '1 second' FROM business_orders;
WITH pieces AS (
    SELECT order_id, order_id||'-'||piece AS serial, piece=quantity AS reject,
           CASE WHEN product='DET-A' THEN 40 ELSE 42 END AS nominal,
           planned_at + (piece+50-quantity)*interval '1 minute' AS first_at
    FROM business_orders CROSS JOIN LATERAL generate_series(1,quantity) piece
), steps AS (
    SELECT *, first_at+seq*interval '10 seconds' AS at_time,
           CASE WHEN reject AND seq=5 THEN 'scrap' ELSE 'good' END AS result
    FROM pieces CROSS JOIN unnest(ARRAY['cnc-op10','cnc-op20','robot-transfer','press-op40',
        'conveyor-inspect','robot-pack']) WITH ORDINALITY AS path(station,seq)
    WHERE NOT reject OR seq<6
), trace AS (
    SELECT *, jsonb_build_object('station',station,'disposition',result) || CASE seq
      WHEN 1 THEN '{"machining":{"wearPct":20}}'::jsonb
      WHEN 5 THEN jsonb_build_object('inspection',jsonb_build_object('unit','mm','lower',nominal-0.02,
        'upper',nominal+0.02,'readings',jsonb_build_array(jsonb_build_object('attempt',1,
        'measured',nominal+CASE WHEN reject THEN 0.04 ELSE 0.001 END,
        'decision',CASE WHEN reject THEN 'reject' ELSE 'accept' END,'time',extract(epoch FROM at_time)*1000))))
      ELSE '{}'::jsonb END AS step FROM steps
)
INSERT INTO business_receipts
SELECT row_number() OVER (ORDER BY at_time,serial), order_id,serial,station,result,at_time,
       jsonb_agg(step) OVER path,lag(station,1,'reserved') OVER path
FROM trace WINDOW path AS (PARTITION BY serial ORDER BY seq) ORDER BY 1;

UPDATE business_cursor SET request_seq = :hours, completion_seq = (SELECT max(source_seq) FROM business_receipts),
    receipts_through = :'anchor'::timestamptz + :hours * interval '1 hour';

-- Rolling frames include the hourly press stop at :55 and the physical break every eight hours.
WITH output AS (
    SELECT (ceil(extract(epoch FROM occurred_at - :'anchor'::timestamptz)/15)*15)::int AS s,
           count(*) FILTER (WHERE station='robot-pack') AS good,
           count(*) FILTER (WHERE disposition='scrap') AS scrap
    FROM business_receipts GROUP BY 1
), frames AS (
    SELECT s, sum(coalesce(good,0)) OVER rolling_hour AS packed, sum(coalesce(scrap,0)) OVER rolling_hour AS rejects,
           sum(CASE WHEN s=0 OR s%28800 > 14400 AND s%28800 <= 15300 THEN 0 ELSE 15 END) OVER rolling_hour AS planned,
           sum(CASE WHEN s%3600 > 3300 AND s%3600 <= 3360 THEN 15 ELSE 0 END) OVER rolling_hour AS lost
    FROM generate_series(0,:last_s,15) AS ticks(s) LEFT JOIN output USING (s)
    WINDOW rolling_hour AS (ORDER BY s ROWS BETWEEN 239 PRECEDING AND CURRENT ROW)
), energy AS (
    INSERT INTO history_energy (observed_ms,kw_plant,kw_production,kw_utilities,kwh_plant,kwh_production,
        kwh_utilities,kwh_per_good_part,kw_cnc_op10,kw_cnc_op20,kw_robot_transfer,kw_press_op40,
        kw_conveyor_inspect,kw_robot_pack,kw_compressor_001,kw_chiller_001,kw_vfd_001,meter_epoch_ms)
    SELECT :epoch_ms+s::bigint*1000,'60','40','20',(s/60.0)::text,(s/90.0)::text,(s/180.0)::text,
           (least(s,3600)/60.0/nullif(packed,0))::text,'10','10','5','8','2','5','10','8','2',:epoch_ms::text
    FROM frames
), ratios AS (
    SELECT *, CASE WHEN lost=0 THEN '1.000001' ELSE ((planned-lost)::numeric/planned)::text END AS availability
    FROM frames WHERE s >= 60
)
INSERT INTO history_line1_oee (observed_ms,line_oee,line_availability,line_performance,line_quality,
    good_parts,scrap_parts,parts_per_hour,cnc_op10_availability,cnc_op20_availability,
    robot_transfer_availability,press_op40_availability,conveyor_inspect_availability,robot_pack_availability,window_min)
SELECT :epoch_ms+s::bigint*1000,(45*packed/planned)::text,availability,
       (45*(packed+rejects)/(planned-lost))::text,(packed/nullif(packed+rejects,0))::text,
       packed::text,rejects::text,(packed*3600/least(s,3600))::text,
       '1','1','1',availability,'1','1',round(least(s,3600)/60.0,1)::text FROM ratios;
SELECT format('ALTER TABLE %s ENABLE TRIGGER expire',tgrelid::regclass)
FROM pg_trigger WHERE tgname = 'expire' \gexec

CREATE TEMP TABLE transitions ON COMMIT DROP AS
SELECT order_id, status, at_time, (extract(epoch FROM at_time)*1000)::bigint AS started,
       CASE WHEN status='closed' THEN 60 END AS duration
FROM business_orders CROSS JOIN (VALUES ('open'),('closed')) t(status)
CROSS JOIN LATERAL (SELECT planned_at+interval '55 minutes' AS at_time) onset;
INSERT INTO downtime_events
SELECT nextval('downtime_events_id_seq'), at_time+coalesce(duration,0)*interval '1 second', 'stop-'||order_id,
       status,'Detroit','Production','Line-1','press-op40','down_unplanned','synthetic pressure loss',
       started,started+duration*1000,duration FROM transitions ORDER BY at_time,duration NULLS FIRST;
INSERT INTO correlation_events
SELECT nextval('correlation_events_id_seq'),at_time+coalesce(duration,0)*interval '1 second','air-'||order_id,
       status,'Detroit','compressor-001','header_pressure',4,'press-op40','Synthetic air loss',
       started,started+duration*1000,duration,NULL FROM transitions ORDER BY at_time,duration NULLS FIRST;
INSERT INTO business_proposals
SELECT :'run','proposal-'||event_id,root_asset,inserted_at,summary,id,inserted_at FROM correlation_events WHERE status='open';
COMMIT;
ANALYZE;
SELECT 'fixture='||json_build_object('server',version(),'bytes',pg_database_size('acme'),
       'orders',count(*),'incompleteOrders',count(*) FILTER (WHERE status <> 'complete'),
       'consumed',sum(consumed),'good',sum(shipped),'scrap',sum(scrapped),
       'estimatedHistoryRows',(SELECT json_object_agg(relname,n_live_tup) FROM pg_stat_user_tables WHERE relname LIKE 'history_%'))
FROM ops_orders;

#!/bin/sh
set -eu

# Run inside the disposable PostgreSQL service. DDL takes exclusive locks.
sh /detroit/health.sh
reject() {
  grants=$1
  change=$2
  result=$(psql -XqAtw -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<SQL
BEGIN;
SET LOCAL lock_timeout = '2s';
$change;
SET LOCAL ROLE acme_reader;
\i /detroit/$grants.sql
ROLLBACK;
SQL
  )
  if [ "$result" != f ]; then
    echo "Expected incompatible schema for: $change. Got: $result" >&2
    exit 1
  fi
  echo "Rejected: $change"
}

reject grants 'ALTER VIEW correlations RENAME COLUMN summary TO old_summary'
reject grants 'ALTER VIEW downtime RENAME COLUMN station TO old_station'
reject grants 'ALTER TABLE correlation_events RENAME COLUMN root_signal TO old_signal'
reject grants 'ALTER TABLE downtime_events ALTER COLUMN inserted_at TYPE timestamp'
reject grants 'GRANT SELECT (reason) ON downtime_events TO acme_reader'
reject grants 'GRANT UPDATE (summary) ON correlation_events TO acme'
reject grants 'GRANT SELECT (station) ON downtime TO acme'
reject grants 'GRANT UPDATE (summary) ON correlations TO acme_reader'

reject grants 'GRANT UPDATE ON business_orders TO detroit_business'
reject grants 'GRANT SELECT ON business_receipts TO acme_reader'
reject grants 'GRANT INSERT ON business_requests TO acme'
reject grants 'GRANT SELECT (order_id) ON business_requests TO acme_reader'
reject grants 'GRANT UPDATE (quantity) ON ops_requests TO acme_reader'
reject grants 'ALTER VIEW ops_requests RENAME COLUMN planned_at TO old_clock'
reject grants 'CREATE OR REPLACE VIEW ops_requests AS SELECT run_id, order_id, product, quantity, planned_at, request_seq FROM business_requests'
reject grants 'DROP VIEW ops_requests'
for view in ops_requests ops_orders ops_business_audit ops_quality_audits ops_containment; do
  reject grants "REVOKE SELECT ON $view FROM acme_reader"
done
reject grants 'GRANT SELECT ON ops_occurrences TO acme_reader'
reject grants 'GRANT SELECT ON business_releases TO acme'
reject grants 'GRANT SELECT ON business_quality_audits TO acme_reader'
reject grants 'REVOKE INSERT ON business_quality_audits FROM detroit_business'
reject grants 'GRANT UPDATE ON business_quality_audits TO detroit_business'
reject grants 'GRANT SELECT ON ops_containment TO detroit_business'
reject grants 'ALTER TABLE business_quality_audits DISABLE TRIGGER verify_quality_audit'
reject grants 'GRANT EXECUTE ON FUNCTION verify_quality_audit() TO detroit_business'
for routine in ops_downtime ops_incidents ops_line_loss; do
  reject grants "REVOKE EXECUTE ON FUNCTION $routine(text,timestamptz,timestamptz) FROM acme_reader"
done
for routine in ops_shifts ops_routes ops_period ops_loss_estimate; do
  reject grants "REVOKE EXECUTE ON FUNCTION $routine(text,timestamptz,timestamptz,text) FROM acme_reader"
done
reject grants 'DROP FUNCTION ops_loss_estimate(text,timestamptz,timestamptz,text)'
reject grants 'GRANT EXECUTE ON FUNCTION ops_routes(text,timestamptz,timestamptz,text) TO acme'
reject grants 'GRANT EXECUTE ON FUNCTION ops_period(text,timestamptz,timestamptz,text) TO detroit_business'
reject grants 'GRANT EXECUTE ON FUNCTION ops_windows(text,timestamptz,timestamptz,text) TO acme_reader'
reject grants 'GRANT EXECUTE ON FUNCTION history_number(text) TO acme'
reject grants 'GRANT EXECUTE ON FUNCTION expire_history() TO acme_reader'
reject grants 'GRANT EXECUTE ON FUNCTION ops_line_loss(text,timestamptz,timestamptz) TO PUBLIC'
reject grants 'GRANT EXECUTE ON FUNCTION ops_event_window(text,timestamptz,timestamptz) TO acme_reader'
reject grants 'REVOKE UPDATE ON business_cursor FROM detroit_business'
reject grants 'ALTER TABLE business_cursor RENAME COLUMN receipts_through TO old_watermark'
reject grants 'GRANT INSERT (summary) ON correlation_events TO detroit_business'
reject grants 'GRANT SELECT ON history_energy TO detroit_business'
reject grants 'GRANT CREATE ON SCHEMA public TO detroit_business'

history_checks() {
  reject history-grants 'REVOKE EXECUTE ON FUNCTION history_number(text) FROM acme_reader'
  reject history-grants 'DROP TABLE history_energy CASCADE'
  reject history-grants 'DROP VIEW sensor_history'
  reject history-grants 'ALTER TABLE history_supply_target RENAME COLUMN observed_ms TO wrong_clock'
  reject history-grants 'ALTER TABLE history_energy RENAME COLUMN kw_plant TO old_kw'
  reject history-grants 'ALTER TABLE history_energy RENAME COLUMN meter_epoch_ms TO old_epoch'
  reject history-grants 'ALTER TABLE history_line1_oee RENAME COLUMN window_min TO old_window'
  reject history-grants 'ALTER VIEW kpi_energy RENAME COLUMN meter_epoch_ms TO old_epoch'
  reject history-grants 'ALTER TABLE history_asset_health RENAME COLUMN worst_asset TO old_worst'
  reject history-grants 'ALTER VIEW kpi_energy RENAME COLUMN kw_plant TO old_kw'
  reject history-grants 'ALTER VIEW sensor_history RENAME COLUMN tag TO old_tag'
  reject history-grants 'DROP VIEW kpi_energy; CREATE VIEW kpi_energy AS SELECT time, kw_plant FROM history_energy; GRANT SELECT ON kpi_energy TO acme_reader'
  reject history-grants 'ALTER VIEW kpi_predictive RENAME TO old_prediction; CREATE TABLE kpi_predictive AS SELECT * FROM old_prediction; GRANT SELECT ON kpi_predictive TO acme_reader'
  reject history-grants 'GRANT SELECT ON kpi_asset_health TO acme'
  reject history-grants 'GRANT UPDATE (value) ON history_vibration_x TO acme'
  reject history-grants 'GRANT INSERT (source) ON kpi_anomaly TO acme_reader'
  reject history-grants 'REVOKE INSERT ON history_predictive FROM acme'
  reject history-grants 'REVOKE SELECT ON kpi_anomaly FROM acme_reader'
  reject history-grants 'GRANT INSERT ON history_vibration_x TO acme_reader'
}
history_checks
sh /detroit/health.sh

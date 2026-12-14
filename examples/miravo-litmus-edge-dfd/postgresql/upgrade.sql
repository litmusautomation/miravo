\set ON_ERROR_STOP on
SET lock_timeout = '5s';
DO $$
BEGIN
  IF current_user <> 'detroit_owner' OR current_database() <> 'acme' OR NOT EXISTS (
    SELECT FROM pg_database WHERE datname = 'acme' AND pg_get_userbyid(datdba) = current_user
  ) THEN
    RAISE EXCEPTION 'Restore the acme database owned by detroit_owner before upgrading';
  END IF;
END $$;
SELECT to_regclass('public.history_line1_oee') IS NULL AS install_history \gset
\if :install_history
  \ir history.sql
\else
  BEGIN;
  ALTER TABLE public.history_line1_oee ADD COLUMN IF NOT EXISTS window_min text;
  ALTER TABLE public.history_energy ADD COLUMN IF NOT EXISTS meter_epoch_ms text;
  SELECT format('CREATE OR REPLACE VIEW public.kpi_energy AS SELECT time, %s,
                 public.history_number(meter_epoch_ms) AS meter_epoch_ms FROM public.history_energy',
                string_agg(format('public.history_number(%I) AS %I', attname, attname), ', ' ORDER BY attnum))
  FROM pg_attribute WHERE attrelid = 'public.kpi_energy'::regclass
    AND attnum > 0 AND NOT attisdropped AND attname NOT IN ('meter_epoch_ms', 'time') \gexec
  COMMIT;
\endif
\getenv business_password DETROIT_BUSINESS_PASSWORD
\ir business.sql
\ir operations.sql
\ir metrics.sql

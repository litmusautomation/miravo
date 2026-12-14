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
\endif
\getenv business_password DETROIT_BUSINESS_PASSWORD
\ir business.sql
\ir operations.sql
\if :metrics
  \ir metrics.sql
\endif

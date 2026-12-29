-- One-time fresh start of the live database, asked for by the owner on 2026-12-30.
-- Removes every company, sign-in and record. The API keys of WaveTech that are
-- still valid are set aside in fresh_start_api_keys; the boot seed gives them to
-- the new first company and drops that table (see src/db/seed.ts).
--
-- Does nothing after 2026-12-31 19:00 UTC, and nothing on a database that does
-- not hold both the wavetech and the zentro company: a new install, a
-- development database or an old backup being brought up to date is left alone.
DO $$
BEGIN
  IF now() >= timestamptz '2026-12-31 19:00:00+00' THEN RETURN; END IF;
  IF (SELECT count(*) FROM companies WHERE slug IN ('wavetech', 'zentro')) <> 2 THEN RETURN; END IF;

  CREATE TABLE fresh_start_api_keys AS
    SELECT k.name, k.prefix, k.key_hash, k.scopes, k.expires_at, k.created_at
    FROM api_keys k JOIN companies c ON c.id = k.company_id
    WHERE c.slug = 'wavetech' AND k.revoked_at IS NULL
    ORDER BY k.id;
  REVOKE ALL ON fresh_start_api_keys FROM hrms_app;

  TRUNCATE TABLE
    webhook_deliveries, webhooks, events, api_keys, notifications, audit_trail, sessions,
    attendance_days, perk_awards, sales, employee_metrics, employee_links,
    leave_applications, leave_ledger, leave_types, loans_advances,
    payslip_lines, payslips, payroll_runs, salary_structures, employee_documents,
    interviews, stage_history, applications, communications, candidate_documents, apply_links,
    employees, candidates, designations, departments, settings, stored_files, sip_counters,
    users, roles, companies
  RESTART IDENTITY CASCADE;
END $$;

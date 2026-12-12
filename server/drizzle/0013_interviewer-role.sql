-- The Interviewer role for companies that already exist; new companies get it from the presets.
INSERT INTO "roles" ("company_id", "name", "label", "description", "permissions", "is_system")
SELECT "id", 'interviewer', 'Interviewer', 'Sees candidates and their own interviews; records the outcome, sets the salary to offer or rejects', ARRAY['recruitment.view'], true
FROM "companies"
ON CONFLICT ("company_id", "name") DO NOTHING;

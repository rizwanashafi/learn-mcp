-- Workflow run metadata for step-13.
-- Stores the Cloudflare Workflow instance ID alongside each import job
-- so get_import_status can report the workflow's own status.

ALTER TABLE import_jobs ADD COLUMN IF NOT EXISTS workflow_id TEXT;

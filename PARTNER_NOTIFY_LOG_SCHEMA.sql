-- ============================================================================
-- Proof that each matched partner was emailed about a new request.
-- Written by app/api/test-booking/requests/route.ts after each "new booking request in your
-- area" email: notified_at + Resend's email id on success, notify_error on failure.
-- Run once in the Supabase SQL editor.
-- ============================================================================

ALTER TABLE request_partner_matches ADD COLUMN IF NOT EXISTS notified_at timestamptz;
ALTER TABLE request_partner_matches ADD COLUMN IF NOT EXISTS notify_email_id text;
ALTER TABLE request_partner_matches ADD COLUMN IF NOT EXISTS notify_error text;

NOTIFY pgrst, 'reload schema';

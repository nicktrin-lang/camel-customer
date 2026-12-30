-- ============================================================================
-- Log of "you missed a booking request" emails to approved partners who are NOT live.
-- Written by lib/missedBookingEmail.ts. It is also the guard that limits each partner to one
-- email per 24 hours, so without this table no such email is sent.
-- Run once in the Supabase SQL editor.
-- ============================================================================

CREATE TABLE IF NOT EXISTS missed_booking_emails (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id      uuid NOT NULL REFERENCES customer_requests(id) ON DELETE CASCADE,
  partner_user_id uuid NOT NULL,
  email           text NOT NULL,
  distance_km     numeric,
  missing         text[] NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz,
  email_id        text,
  error           text,
  UNIQUE (request_id, partner_user_id)
);

CREATE INDEX IF NOT EXISTS missed_booking_emails_partner_idx ON missed_booking_emails (partner_user_id, created_at);

-- Written and read only with the service role.
ALTER TABLE missed_booking_emails ENABLE ROW LEVEL SECURITY;

NOTIFY pgrst, 'reload schema';

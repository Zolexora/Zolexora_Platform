ALTER TABLE public.zolexora_auth_users
  ADD COLUMN IF NOT EXISTS email_otp_hash TEXT,
  ADD COLUMN IF NOT EXISTS email_otp_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS email_otp_attempts INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'zolexora_auth_users_email_otp_attempts_check'
      AND conrelid = 'public.zolexora_auth_users'::regclass
  ) THEN
    ALTER TABLE public.zolexora_auth_users
      ADD CONSTRAINT zolexora_auth_users_email_otp_attempts_check CHECK (email_otp_attempts >= 0);
  END IF;
END $$;

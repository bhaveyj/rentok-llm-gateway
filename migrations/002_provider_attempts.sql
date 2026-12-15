ALTER TABLE request_usage
    ADD COLUMN IF NOT EXISTS provider_attempts jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(provider_attempts) = 'array');

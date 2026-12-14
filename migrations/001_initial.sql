CREATE TABLE IF NOT EXISTS gateway_keys (
    id uuid PRIMARY KEY,
    key_hash text NOT NULL UNIQUE,
    label text NOT NULL,
    request_limit integer NOT NULL CHECK (request_limit BETWEEN 1 AND 1000000),
    requests_used integer NOT NULL DEFAULT 0 CHECK (requests_used BETWEEN 0 AND request_limit),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS request_usage (
    id uuid PRIMARY KEY,
    key_id uuid NOT NULL REFERENCES gateway_keys (id),
    model text NOT NULL,
    status text NOT NULL CHECK (status IN ('pending', 'succeeded', 'provider_error', 'provider_timeout')),
    input_tokens integer CHECK (input_tokens >= 0),
    output_tokens integer CHECK (output_tokens >= 0),
    estimated_cost_nanos bigint CHECK (estimated_cost_nanos >= 0),
    started_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    CHECK ((status = 'pending') = (completed_at IS NULL)),
    CHECK ((status = 'succeeded') = (input_tokens IS NOT NULL AND output_tokens IS NOT NULL AND estimated_cost_nanos IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS request_usage_key_id_idx ON request_usage (key_id);

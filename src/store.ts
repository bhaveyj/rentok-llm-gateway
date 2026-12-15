import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import type { ProviderResult } from './provider.js';
import type { ProviderAttempt } from './routing.js';

type Reservation = 'admitted' | 'budget_exhausted' | 'invalid_key';

interface SummaryRow {
  key_id: string;
  request_limit: number;
  requests_used: number;
  input_tokens: string;
  output_tokens: string;
  recorded_spend_nanos: string;
  requests_with_unknown_usage: number;
  fallback_requests: number;
}

export function connect(databaseUrl: string): Pool {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 10,
    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
  });
  pool.on('error', () => console.error('Idle database connection failed.'));
  return pool;
}

export async function migrate(pool: Pool): Promise<void> {
  const migrationFiles = ['001_initial.sql', '002_provider_attempts.sql'];
  const migrations = await Promise.all(migrationFiles.map((file) =>
    readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8')));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(1608236008, 1)');
    for (const migration of migrations) await client.query(migration);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export class GatewayStore {
  constructor(private readonly pool: Pool) {}

  async ready(): Promise<void> {
    await this.pool.query('SELECT 1 FROM gateway_keys LIMIT 1');
  }

  async createKey(keyHash: string, label: string, limit: number): Promise<string | null> {
    const result = await this.pool.query<{ id: string }>(`
      INSERT INTO gateway_keys (id, key_hash, label, request_limit)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (key_hash) DO NOTHING
      RETURNING id
    `, [randomUUID(), keyHash, label, limit]);
    return result.rows[0]?.id ?? null;
  }

  async reserve(keyHash: string, requestId: string, model: string): Promise<Reservation> {
    // One statement commits both the admission and its usage row before provider I/O.
    const result = await this.pool.query<{ state: Reservation }>(`
      WITH admitted_key AS (
        UPDATE gateway_keys
        SET requests_used = requests_used + 1
        WHERE key_hash = $1 AND requests_used < request_limit
        RETURNING id
      ), logged_request AS (
        INSERT INTO request_usage (id, key_id, model, status)
        SELECT $2, id, $3, 'pending' FROM admitted_key
        RETURNING id
      )
      SELECT CASE
        WHEN EXISTS (SELECT 1 FROM logged_request) THEN 'admitted'
        WHEN EXISTS (SELECT 1 FROM gateway_keys WHERE key_hash = $1) THEN 'budget_exhausted'
        ELSE 'invalid_key'
      END AS state
    `, [keyHash, requestId, model]);
    const reservation = result.rows[0]?.state;
    if (!reservation) throw new Error('Budget reservation returned no result.');
    return reservation;
  }

  async finish(requestId: string, outcome: ProviderResult, attempts: ProviderAttempt[]): Promise<void> {
    const usage = outcome.status === 'succeeded' ? outcome : null;
    const result = await this.pool.query(`
      UPDATE request_usage
      SET status = $2, model = COALESCE($3, model), input_tokens = $4,
          output_tokens = $5, estimated_cost_nanos = $6, completed_at = now(),
          provider_attempts = $7::jsonb
      WHERE id = $1 AND status = 'pending'
    `, [requestId, outcome.status, usage?.model ?? null, usage?.inputTokens ?? null,
      usage?.outputTokens ?? null, usage?.costNanos.toString() ?? null, JSON.stringify(attempts)]);

    if (result.rowCount !== 1) throw new Error('Usage record could not be finalized.');
  }

  async summary(keyHash: string): Promise<SummaryRow | null> {
    const result = await this.pool.query<SummaryRow>(`
      SELECT k.id AS key_id, k.request_limit, k.requests_used,
             COALESCE(SUM(u.input_tokens), 0)::text AS input_tokens,
             COALESCE(SUM(u.output_tokens), 0)::text AS output_tokens,
             COALESCE(SUM(u.estimated_cost_nanos), 0)::text AS recorded_spend_nanos,
             (COUNT(u.id) FILTER (WHERE u.estimated_cost_nanos IS NULL
                 OR jsonb_array_length(u.provider_attempts) > 1))::int AS requests_with_unknown_usage,
             (COUNT(u.id) FILTER (WHERE jsonb_array_length(u.provider_attempts) > 1))::int AS fallback_requests
      FROM gateway_keys k
      LEFT JOIN request_usage u ON u.key_id = k.id
      WHERE k.key_hash = $1
      GROUP BY k.id
    `, [keyHash]);
    return result.rows[0] ?? null;
  }
}

import { databaseUrl } from './config.js';
import { generateKey, hashKey } from './keys.js';
import { connect, GatewayStore, migrate } from './store.js';

function parseLimit(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const limit = Number(value);
  return Number.isSafeInteger(limit) && limit >= 1 && limit <= 1_000_000 ? limit : null;
}

async function main() {
  const [command, label, rawLimit, ...extra] = process.argv.slice(2);

  if (command === 'generate-key') {
    console.log(generateKey());
    return;
  }

  if (command !== 'migrate' && command !== 'create-key') {
    throw new Error('Use migrate, create-key <label> <request-limit>, or generate-key.');
  }

  const limit = parseLimit(rawLimit);
  if (command === 'create-key' && (!label?.trim() || label.length > 80 || limit === null || extra.length)) {
    throw new Error('Use create-key with a label (1–80 characters) and a request limit (1–1000000).');
  }

  const reviewerKey = command === 'migrate' ? process.env.REVIEWER_GATEWAY_KEY?.trim() : undefined;
  const reviewerHash = reviewerKey ? hashKey(reviewerKey) : null;
  const reviewerLimit = parseLimit(process.env.REVIEWER_REQUEST_LIMIT ?? '20');
  if (reviewerHash && reviewerLimit === null) throw new Error('Set a valid REVIEWER_REQUEST_LIMIT.');

  const pool = connect(databaseUrl());
  const store = new GatewayStore(pool);

  try {
    if (command === 'migrate') {
      await migrate(pool);
      if (reviewerHash && reviewerLimit !== null) await store.createKey(reviewerHash, 'Reviewer', reviewerLimit);
      console.log('Database schema ready.');
    } else if (label && limit !== null) {
      const key = generateKey();
      const id = await store.createKey(hashKey(key), label.trim(), limit);
      if (!id) throw new Error('Generated key already exists.');
      console.log(key);
    }
  } catch {
    throw new Error('Database command failed. Check database availability and configuration.');
  } finally {
    await pool.end();
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});

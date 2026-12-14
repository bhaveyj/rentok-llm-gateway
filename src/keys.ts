import { createHash, randomBytes } from 'node:crypto';

const keyPattern = /^rgw_[A-Za-z0-9_-]{43}$/;

export function generateKey(): string {
  return `rgw_${randomBytes(32).toString('base64url')}`;
}

export function hashKey(key: string): string {
  if (!keyPattern.test(key)) throw new Error('Use a gateway-issued key.');
  return createHash('sha256').update(key).digest('hex');
}

export function bearerHash(header: string | undefined): string | null {
  const key = /^Bearer (\S+)$/i.exec(header ?? '')?.[1];
  return key && keyPattern.test(key) ? hashKey(key) : null;
}

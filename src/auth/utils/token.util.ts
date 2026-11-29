import { createHash, randomBytes } from 'crypto';

export function generateOpaqueToken(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Parses TTL strings like `15m`, `7d`, `24h`, `30s` into milliseconds. */
export function ttlToMs(ttl: string): number {
  const match = /^(\d+)\s*([smhd])$/i.exec(ttl.trim());
  if (!match) {
    throw new Error(`Invalid TTL format: ${ttl}`);
  }
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const msByUnit: Record<string, number> = {
    s: 1_000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
  };
  return amount * msByUnit[unit];
}

/** Parses TTL strings like `15m`, `7d`, `24h`, `30s` into a future Date. */
export function expiresAtFromTtl(ttl: string, from: Date = new Date()): Date {
  return new Date(from.getTime() + ttlToMs(ttl));
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

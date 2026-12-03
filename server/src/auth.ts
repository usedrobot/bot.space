// Pilot sign-in: one account (the owner's email) + scrypt password hash from the server's secret env.
// No password table. Sessions survive restarts via a 0600 file holding only SHA-256 hashes of the ids.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

const N = 2 ** 15, R = 8, P = 1, KEYLEN = 64;
const MAXMEM = 64 * 1024 * 1024;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, salt, key] = parts;
  const expected = Buffer.from(key, 'base64');
  const got = scryptSync(password, Buffer.from(salt, 'base64'), expected.length,
    { N: Number(n), r: Number(r), p: Number(p), maxmem: MAXMEM });
  return got.length === expected.length && timingSafeEqual(got, expected);
}

export function sameEmail(a: string, b: string): boolean {
  const x = Buffer.from(a.trim().toLowerCase()), y = Buffer.from(b.trim().toLowerCase());
  return x.length === y.length && timingSafeEqual(x, y);
}

export class Sessions {
  private map = new Map<string, number>(); // sha256(id) → expiry ms
  constructor(private ttlMs: number, private file?: string) {
    if (file && existsSync(file)) {
      try {
        const rows = JSON.parse(readFileSync(file, 'utf8')) as Record<string, number>;
        for (const [k, exp] of Object.entries(rows)) if (typeof exp === 'number' && exp > Date.now()) this.map.set(k, exp);
      } catch { /* unreadable: start empty */ }
    }
  }
  private key(id: string) { return createHash('sha256').update(id).digest('hex'); }
  private save() {
    if (!this.file) return;
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.map)), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
  create(): string {
    const id = randomBytes(32).toString('base64url');
    this.map.set(this.key(id), Date.now() + this.ttlMs);
    this.save();
    return id;
  }
  valid(id: string | undefined): boolean {
    if (!id) return false;
    const k = this.key(id), exp = this.map.get(k);
    if (!exp) return false;
    if (exp < Date.now()) { this.map.delete(k); this.save(); return false; }
    return true;
  }
  revoke(id: string | undefined) { if (id && this.map.delete(this.key(id))) this.save(); }
}

/** Fixed-window failure counter per key (client IP). */
export class LoginLimiter {
  private fails = new Map<string, { n: number; until: number }>();
  constructor(private max = 5, private windowMs = 15 * 60_000) {}
  blocked(key: string): boolean {
    const f = this.fails.get(key);
    if (!f) return false;
    if (f.until < Date.now()) { this.fails.delete(key); return false; }
    return f.n >= this.max;
  }
  fail(key: string) {
    const f = this.fails.get(key);
    if (!f || f.until < Date.now()) this.fails.set(key, { n: 1, until: Date.now() + this.windowMs });
    else f.n += 1;
  }
  clear(key: string) { this.fails.delete(key); }
}

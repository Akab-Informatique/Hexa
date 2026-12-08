import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

// scrypt cost. Older hashes are "scrypt$salt$key" (N=16384); new ones carry their own parameters so the cost can be raised again
// later, and an old hash is upgraded the next time its owner signs in (needsRehash).
type Cost = { N: number; r: number; p: number };
const LEGACY: Cost = { N: 16384, r: 8, p: 1 };
const CURRENT: Cost = { N: 65536, r: 8, p: 1 };
const scryptAsync = (pw: string, salt: Buffer, len: number, o: Cost) =>
  new Promise<Buffer>((resolve, reject) => scrypt(pw, salt, len, { ...o, maxmem: 256 * o.N * o.r }, (e, k) => (e ? reject(e) : resolve(k))));

export const MIN_PASSWORD = 12;
export const MAX_PASSWORD = 1024;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 32, CURRENT);
  return `scrypt2$${CURRENT.N}$${CURRENT.r}$${CURRENT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

function parseHash(stored: string): { o: Cost; salt: string; key: string } | null {
  const parts = stored.split("$");
  if (parts[0] === "scrypt" && parts.length === 3 && parts[1] && parts[2]) return { o: LEGACY, salt: parts[1], key: parts[2] };
  if (parts[0] === "scrypt2" && parts.length === 6 && parts[4] && parts[5]) {
    const [N, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
    // The parameters come from our own database, but a damaged row must never ask for absurd memory.
    if (![N, r, p].every(Number.isInteger) || N < 2 ** 14 || N > 2 ** 20 || (N & (N - 1)) !== 0 || r < 1 || r > 16 || p < 1 || p > 4) return null;
    return { o: { N, r, p }, salt: parts[4], key: parts[5] };
  }
  return null;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const h = parseHash(stored);
  if (!h) return false;
  const expected = Buffer.from(h.key, "base64");
  const actual = await scryptAsync(password, Buffer.from(h.salt, "base64"), expected.length, h.o);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** True for a hash made with a lower cost than the current one: re-hash it after a successful sign-in. */
export const needsRehash = (stored: string) => { const h = parseHash(stored); return h !== null && h.o.N < CURRENT.N; };

export const randomToken = (bytes = 32) => randomBytes(bytes).toString("hex");
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Memorable-enough one-time password (shown once, must be changed at first login). */
export function temporaryPassword(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(16);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

// ---- Sealing (TOTP secrets, integration credentials) with APP_SECRET ----
const key = (secret: string) => createHash("sha256").update(secret).digest();

export function seal(plain: string, secret: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(secret), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64")).join(".");
}

export function unseal(payload: string, secret: string): string {
  const [iv, tag, enc] = payload.split(".").map((p) => Buffer.from(p, "base64"));
  if (!iv || !tag || !enc) throw new Error("bad ciphertext");
  const d = createDecipheriv("aes-256-gcm", key(secret), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}

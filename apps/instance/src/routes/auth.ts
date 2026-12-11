import { Hono, type Context } from "hono";
import * as OTPAuth from "otpauth";
import QRCode from "qrcode";
import { z } from "zod";
import { config } from "../config.ts";
import { pool } from "../db.ts";
import { audit } from "../auth/access.ts";
import { hashPassword, MAX_PASSWORD, MIN_PASSWORD, needsRehash, seal, sha256, unseal, verifyPassword } from "../auth/crypto.ts";
import { hit } from "../auth/hardening.ts";
import { clientIp, createSession, destroySession, mustHaveMfa, requireStage, type AuthCtx, type Env } from "../auth/session.ts";
import * as license from "../license.ts";

const MAX_FAILS = 5;
const LOCK_MINUTES = 15;
/** Per-IP throttle on top of the per-account lockout: 20 attempts / 10 minutes (shared by sign-in, second factor and one-time links). */
const throttled = (ip: string) => hit(`auth|${ip}`, 20, 600_000);

const totp = (secretB32: string, email: string) =>
  new OTPAuth.TOTP({ issuer: license.current().branding.appName, label: email, secret: OTPAuth.Secret.fromBase32(secretB32) });

const toPublicUser = (a: { user: { id: string; email: string; name: string; kind: string; locale: string; isMaster: boolean; totpEnabled: boolean; clientId: string | null } }) => a.user;

/**
 * Verifies a TOTP code under the same limits as /login: per-IP throttle, per-account lockout
 * (shared failed_logins / locked_until). Returns a Response to send when refused, null when the code is valid.
 * When the lock triggers, the current session is deleted so guessing cannot continue on it.
 */
async function checkCode(c: Context<Env>, a: AuthCtx, code: string, setup: boolean): Promise<Response | null> {
  const ip = clientIp(c);
  if (throttled(ip)) return c.json({ error: "too_many_attempts" }, 429);
  const r = await pool.query("select totp_secret_enc, failed_logins, locked_until from users where id = $1", [a.user.id]);
  const u = r.rows[0];
  if (!u) return c.json({ error: "invalid_code" }, 401);
  if (u.locked_until && new Date(u.locked_until) > new Date()) return c.json({ error: "too_many_attempts" }, 429);
  if (!u.totp_secret_enc) return c.json({ error: setup ? "setup_first" : "invalid_code" }, setup ? 409 : 401);
  const secret = unseal(u.totp_secret_enc, config.appSecret);
  const delta = totp(secret, a.user.email).validate({ token: code, window: 1 });
  if (delta !== null) {
    // A code works once: the 30-second step it belongs to must be newer than the last accepted one (atomic, so two parallel uses cannot both pass).
    const step = Math.floor(Date.now() / 30_000) + delta;
    const fresh = await pool.query("update users set totp_last_step = $2 where id = $1 and (totp_last_step is null or totp_last_step < $2) returning id", [a.user.id, step]);
    if (fresh.rowCount) {
      if (u.failed_logins || u.locked_until) await pool.query("update users set failed_logins = 0, locked_until = null where id = $1", [a.user.id]);
      return null;
    }
  }
  // Counted in the database, not from the value read above: parallel guesses must each add one.
  const upd = await pool.query(
    "update users set failed_logins = failed_logins + 1, locked_until = case when failed_logins + 1 >= $2 then $3::timestamptz else locked_until end where id = $1 returning failed_logins",
    [a.user.id, MAX_FAILS, new Date(Date.now() + LOCK_MINUTES * 60_000)],
  );
  const lock = (upd.rows[0]?.failed_logins ?? MAX_FAILS) >= MAX_FAILS;
  await audit("mfa.failed", { userId: a.user.id, ip });
  if (lock) {
    await pool.query("delete from sessions where id = $1", [a.sessionId]);
    return c.json({ error: "too_many_attempts" }, 429);
  }
  return c.json({ error: "invalid_code" }, 401);
}

export const authRoutes = new Hono<Env>();

authRoutes.get("/me", (c) => {
  const a = c.get("auth");
  if (!a) return c.json({ stage: "anonymous" });
  return c.json({ stage: a.stage, user: toPublicUser(a), rights: a.rights, mfaRequired: mustHaveMfa(a.user) });
});

authRoutes.post("/login", async (c) => {
  const ip = clientIp(c);
  if (throttled(ip)) return c.json({ error: "too_many_attempts" }, 429);
  const body = z.object({ email: z.string().email().max(200), password: z.string().min(1).max(MAX_PASSWORD) }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid_credentials" }, 401);
  const r = await pool.query("select * from users where lower(email) = lower($1)", [body.data.email]);
  const u = r.rows[0];
  const fail = async () => {
    if (u) {
      const fails = u.failed_logins + 1;
      await pool.query("update users set failed_logins = $2, locked_until = $3 where id = $1", [
        u.id, fails, fails >= MAX_FAILS ? new Date(Date.now() + LOCK_MINUTES * 60_000) : u.locked_until,
      ]);
    }
    await audit("login.failed", { userId: u?.id, target: body.data.email, ip });
    return c.json({ error: "invalid_credentials" }, 401);
  };
  // Same work and same answer whether the account exists, is locked or the password is wrong.
  const ok = u ? await verifyPassword(body.data.password, u.password_hash) : (await hashPassword("x"), false);
  if (!u || !ok || !u.active || (u.locked_until && new Date(u.locked_until) > new Date())) return fail();
  await pool.query("update users set failed_logins = 0, locked_until = null, last_login_at = now() where id = $1", [u.id]);
  // Hashes made with an older, cheaper scrypt setting are upgraded now that the password is known.
  if (needsRehash(u.password_hash)) await pool.query("update users set password_hash = $2 where id = $1", [u.id, await hashPassword(body.data.password)]);
  await createSession(c, u.id, false);
  await audit("login.ok", { userId: u.id, ip });
  const stage = u.totp_enabled ? "mfa" : mustHaveMfa({ kind: u.kind, billRole: u.bill_role }) ? "mfa-setup" : u.must_change_password ? "password" : "ready";
  return c.json({ stage });
});

authRoutes.post("/logout", async (c) => {
  const a = c.get("auth");
  await destroySession(c);
  if (a) await audit("logout", { userId: a.user.id, ip: clientIp(c) });
  return c.json({ ok: true });
});

// ---- Second factor ----
authRoutes.post("/mfa/verify", requireStage("mfa"), async (c) => {
  const a = c.get("auth")!;
  const { code } = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(await c.req.json().catch(() => ({})));
  const denied = await checkCode(c, a, code, false);
  if (denied) return denied;
  await pool.query("update sessions set mfa_verified = true where id = $1", [a.sessionId]);
  return c.json({ stage: a.user.mustChangePassword ? "password" : "ready" });
});

authRoutes.post("/mfa/setup", requireStage("mfa-setup", "ready", "password"), async (c) => {
  const a = c.get("auth")!;
  if (a.user.totpEnabled) return c.json({ error: "already_enabled" }, 409);
  const secret = new OTPAuth.Secret({ size: 20 }).base32;
  await pool.query("update users set totp_secret_enc = $2 where id = $1", [a.user.id, seal(secret, config.appSecret)]);
  const uri = totp(secret, a.user.email).toString();
  return c.json({ secret, uri, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) });
});

authRoutes.post("/mfa/enable", requireStage("mfa-setup", "ready", "password"), async (c) => {
  const a = c.get("auth")!;
  const { code } = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(await c.req.json().catch(() => ({})));
  const denied = await checkCode(c, a, code, true);
  if (denied) return denied;
  await pool.query("update users set totp_enabled = true where id = $1", [a.user.id]);
  await pool.query("update sessions set mfa_verified = true where id = $1", [a.sessionId]);
  await audit("mfa.enabled", { userId: a.user.id });
  return c.json({ stage: a.user.mustChangePassword ? "password" : "ready" });
});

// ---- Password ----
authRoutes.post("/password", requireStage("password", "ready"), async (c) => {
  const a = c.get("auth")!;
  const body = z.object({ current: z.string().max(MAX_PASSWORD), next: z.string().min(MIN_PASSWORD).max(MAX_PASSWORD) }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "password_too_short", message: `Le mot de passe doit contenir au moins ${MIN_PASSWORD} caractères.`, min: MIN_PASSWORD }, 400);
  const r = await pool.query("select password_hash from users where id = $1", [a.user.id]);
  if (!(await verifyPassword(body.data.current, r.rows[0].password_hash))) return c.json({ error: "current_password_wrong" }, 401);
  if (body.data.current === body.data.next) return c.json({ error: "password_same" }, 400);
  await pool.query("update users set password_hash = $2, must_change_password = false where id = $1", [a.user.id, await hashPassword(body.data.next)]);
  // Drop every other session of this user.
  await pool.query("delete from sessions where user_id = $1 and id <> $2", [a.user.id, a.sessionId]);
  await audit("password.changed", { userId: a.user.id, ip: clientIp(c) });
  return c.json({ stage: "ready" });
});

authRoutes.post("/locale", requireStage("ready", "password", "mfa-setup"), async (c) => {
  const { locale } = z.object({ locale: z.enum(["fr", "en"]) }).parse(await c.req.json().catch(() => ({})));
  await pool.query("update users set locale = $2 where id = $1", [c.get("auth")!.user.id, locale]);
  return c.json({ ok: true });
});

// ---- One-time link (client portal welcome email): choose a password without knowing the current one ----
authRoutes.post("/set-password", async (c) => {
  const ip = clientIp(c);
  if (throttled(ip)) return c.json({ error: "too_many_attempts" }, 429);
  const b = z.object({ token: z.string().min(20).max(200), password: z.string().min(MIN_PASSWORD).max(MAX_PASSWORD) }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "password_too_short", message: `Le mot de passe doit contenir au moins ${MIN_PASSWORD} caractères.`, min: MIN_PASSWORD }, 400);
  // Claimed atomically: one use only, and only while valid.
  const t = (await pool.query(
    "update password_tokens set used_at = now() where token_hash = $1 and used_at is null and expires_at > now() returning user_id", [sha256(b.data.token)])).rows[0];
  if (!t) return c.json({ error: "link_invalid" }, 410);
  const u = (await pool.query("update users set password_hash = $2, must_change_password = false, failed_logins = 0, locked_until = null where id = $1 and active returning id", [t.user_id, await hashPassword(b.data.password)])).rows[0];
  if (!u) return c.json({ error: "link_invalid" }, 410);
  await pool.query("delete from sessions where user_id = $1", [u.id]);
  await audit("password.set_by_link", { userId: u.id, ip });
  return c.json({ ok: true });
});

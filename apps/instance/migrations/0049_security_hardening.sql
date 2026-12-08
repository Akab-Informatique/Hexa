-- Security audit 2026-12: a TOTP code can be used once (the last accepted 30-second step is remembered). Additive only.
alter table users add column if not exists totp_last_step bigint;

-- Sessions and one-time links are purged when they expire (see index.ts); these make that cheap.
create index if not exists sessions_expires_idx on sessions (expires_at);
create index if not exists password_tokens_expires_idx on password_tokens (expires_at);

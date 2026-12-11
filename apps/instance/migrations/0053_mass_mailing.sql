-- Lot C: mass email to clients (LCAP-compliant) and the per-client opt-out. Additive only.
alter table clients add column if not exists mass_mail_opt_out_at timestamptz;
alter table clients add column if not exists mass_mail_opt_out_source text; -- 'link' (the client), 'staff' (an administrator)

create table if not exists mass_mailings (
  id uuid primary key default gen_random_uuid(),
  subject text not null,
  body text not null,
  attachment_name text,
  attachment_type text,
  attachment_b64 text,
  filters jsonb not null default '{}'::jsonb,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  status text not null default 'queued' check (status in ('queued','sending','done','failed')),
  total_count integer not null default 0,
  sent_count integer not null default 0,
  failed_count integer not null default 0,
  skipped_count integer not null default 0,
  finished_at timestamptz
);
create index if not exists mass_mailings_created_idx on mass_mailings (created_at desc);
create index if not exists mass_mailings_status_idx on mass_mailings (status);

create table if not exists mass_mailing_recipients (
  id uuid primary key default gen_random_uuid(),
  mailing_id uuid not null references mass_mailings(id) on delete cascade,
  client_id uuid references clients(id) on delete set null,
  client_name text not null default '',
  email text not null,
  status text not null default 'pending' check (status in ('pending','sent','failed','skipped')),
  error text,
  sent_at timestamptz
);
create index if not exists mass_mailing_recipients_mailing_idx on mass_mailing_recipients (mailing_id, status);
create index if not exists mass_mailing_recipients_client_idx on mass_mailing_recipients (client_id);

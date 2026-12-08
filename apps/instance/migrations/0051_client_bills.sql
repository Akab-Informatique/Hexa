-- Client bill deposit and approval (La Marée): per-client chart (centres x accounts), bills with allocation lines,
-- files kept in the database until filed, and a tamper-evident event log (hash chain, immutable by triggers).
alter table users add column if not exists bill_role text check (bill_role in ('entry', 'approver'));

create table if not exists client_bill_settings (
  client_id uuid primary key references clients(id) on delete cascade,
  enabled boolean not null default false,
  auto_approve_below integer not null default 0 check (auto_approve_below >= 0),     -- cents; 0 = off
  second_approval_above integer check (second_approval_above is null or second_approval_above >= 0), -- cents; null = off
  allow_self_approval boolean not null default true,
  authorize_payment boolean not null default false,
  notify_mode text not null default 'immediate' check (notify_mode in ('immediate', 'digest')),
  staff_notify_email text,
  sp_drive text,
  sp_root text,
  updated_at timestamptz not null default now()
);

create table if not exists bill_centres (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients(id) on delete cascade,
  code text not null,
  name text not null,
  active boolean not null default true,
  sort integer not null default 0,
  unique (client_id, code)
);
create table if not exists bill_accounts (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients(id) on delete cascade,
  number text not null,
  description text not null,
  internal_note text,                       -- staff only, never sent to the client
  active boolean not null default true,
  unique (client_id, number)
);
create table if not exists bill_centre_accounts (
  centre_id uuid not null references bill_centres(id) on delete cascade,
  account_id uuid not null references bill_accounts(id) on delete cascade,
  suggested_vendor text,
  primary key (centre_id, account_id)
);
create index if not exists bill_centre_accounts_account_idx on bill_centre_accounts (account_id);

create table if not exists bills (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients(id) on delete cascade,
  status text not null default 'draft' check (status in ('draft','submitted','returned','refused','awaiting_second','approved','processing','filed','to_fix')),
  title text not null,
  vendor text,
  number text,
  bill_date date,
  total_cents bigint check (total_cents is null or total_cents >= 0),
  gst_cents bigint check (gst_cents is null or gst_cents >= 0),
  qst_cents bigint check (qst_cents is null or qst_cents >= 0),
  payment_mode text check (payment_mode in ('to_pay','paid','credit_card')),
  note text,
  created_by uuid references users(id) on delete set null,
  submitted_at timestamptz,
  approved_at timestamptz,
  approved_by uuid references users(id) on delete set null,
  second_approved_by uuid references users(id) on delete set null,
  staff_message text,
  version integer not null default 1,
  sp_status text not null default 'none' check (sp_status in ('none','pending','done','error')),
  sp_attempts integer not null default 0,
  sp_error text,
  sp_paths jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists bills_client_status_idx on bills (client_id, status);
create index if not exists bills_status_idx on bills (status, approved_at);
create index if not exists bills_sp_idx on bills (sp_status) where sp_status in ('pending','error');

create table if not exists bill_lines (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references bills(id) on delete cascade,
  centre_id uuid not null references bill_centres(id),
  account_id uuid not null references bill_accounts(id),
  amount_cents bigint not null check (amount_cents >= 0),
  sort integer not null default 0
);
create index if not exists bill_lines_bill_idx on bill_lines (bill_id);

create table if not exists bill_files (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references bills(id) on delete cascade,
  name text not null,
  mime text not null,
  size integer not null,
  sha256 text not null,
  data_b64 text not null,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists bill_files_bill_idx on bill_files (bill_id);

-- The log outlives everything: no FK that could cascade-delete it (a bill is never hard-deleted once it has events).
create table if not exists bill_events (
  id bigserial primary key,
  bill_id uuid not null,
  at timestamptz not null default now(),
  user_id uuid,
  user_name text,
  user_email text,
  role text,
  action text not null,
  comment text,
  ip text,
  user_agent text,
  device text,
  mfa boolean,
  snapshot jsonb not null,
  confirmation text,
  prev_hash text not null,
  hash text not null
);
create index if not exists bill_events_bill_idx on bill_events (bill_id, id);

create or replace function bill_events_immutable() returns trigger language plpgsql as $$
begin raise exception 'bill_events is append-only'; end $$;
drop trigger if exists bill_events_no_update on bill_events;
create trigger bill_events_no_update before update on bill_events for each row execute function bill_events_immutable();
drop trigger if exists bill_events_no_delete on bill_events;
create trigger bill_events_no_delete before delete on bill_events for each row execute function bill_events_immutable();
drop trigger if exists bill_events_no_truncate on bill_events;
create trigger bill_events_no_truncate before truncate on bill_events for each statement execute function bill_events_immutable();

-- Extra mailboxes a person reads through Outlook (shared / delegated). Only addresses Microsoft confirmed the person can open are kept;
-- Microsoft still enforces the access on every read with the person's own token.
create table if not exists ms_mailboxes (
  user_id uuid not null references users(id) on delete cascade,
  address text not null,
  added_at timestamptz not null default now(),
  primary key (user_id, address)
);

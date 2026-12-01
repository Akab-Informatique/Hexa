-- Credit notes (notes de crédit): draft -> issued -> void. An issued credit note linked to an invoice is applied to it as a
-- payment (method 'credit_note') so balances and the paid status keep one rule. Always mirrored to QuickBooks as a CreditMemo.
create sequence if not exists credit_note_seq start 1001;

create table if not exists credit_notes (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  client_id uuid not null references clients(id) on delete restrict,
  invoice_id uuid references invoices(id) on delete set null,
  status text not null default 'draft' check (status in ('draft', 'issued', 'void')),
  issue_date date not null default current_date,
  reason text not null default '',
  notes text not null default '',
  subtotal numeric(12, 2) not null default 0,
  gst numeric(12, 2) not null default 0,
  qst numeric(12, 2) not null default 0,
  total numeric(12, 2) not null default 0,
  issued_at timestamptz,
  voided_at timestamptz,
  emailed_at timestamptz,
  quickbooks_id text,
  quickbooks_link_id text,
  quickbooks_synced_at timestamptz,
  quickbooks_error text not null default '',
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists credit_notes_client_idx on credit_notes (client_id);
create index if not exists credit_notes_invoice_idx on credit_notes (invoice_id);

create table if not exists credit_note_lines (
  id uuid primary key default gen_random_uuid(),
  credit_note_id uuid not null references credit_notes(id) on delete cascade,
  position integer not null default 0,
  description text not null,
  quantity numeric(10, 2) not null default 1,
  unit_price numeric(12, 2) not null default 0,
  taxable boolean not null default true,
  amount numeric(12, 2) not null default 0
);
create index if not exists credit_note_lines_idx on credit_note_lines (credit_note_id, position);

-- The payment that a credit note made on an invoice (removed again when the credit note is voided).
alter table invoice_payments add column if not exists credit_note_id uuid references credit_notes(id) on delete cascade;
create index if not exists invoice_payments_credit_idx on invoice_payments (credit_note_id) where credit_note_id is not null;

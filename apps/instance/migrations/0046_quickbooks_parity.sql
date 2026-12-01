-- QuickBooks parity: item mapping, tax-total check, payments pushed back, customer detail sync, pending voids.

-- Our copy of the QuickBooks Item list (pick lists); refreshed by "Sync items".
create table if not exists quickbooks_items (
  id text primary key,
  name text not null,
  type text not null default '',
  active boolean not null default true,
  sku text not null default '',
  synced_at timestamptz not null default now()
);

-- The QuickBooks item a service is sold under (null = the default item).
alter table services add column if not exists qb_item_id text;

-- QuickBooks' own tax total after a push, and whether it differs from the portal's GST + QST.
alter table invoices add column if not exists quickbooks_tax_total numeric(12,2);
alter table invoices add column if not exists quickbooks_tax_mismatch boolean not null default false;
alter table credit_notes add column if not exists quickbooks_tax_total numeric(12,2);
alter table credit_notes add column if not exists quickbooks_tax_mismatch boolean not null default false;

-- A payment recorded here and pushed to QuickBooks as a Payment (never twice: the id is kept).
alter table invoice_payments add column if not exists quickbooks_id text;
alter table invoice_payments add column if not exists quickbooks_error text not null default '';
create index if not exists invoice_payments_qb_pending_idx on invoice_payments (invoice_id) where quickbooks_id is null and credit_note_id is null and method <> 'quickbooks';

-- Customer detail (e-mail, phone, billing address) is sent again only when it changed since the last sync.
alter table clients add column if not exists qb_synced_at timestamptz;
alter table clients add column if not exists qb_sync_hash text not null default '';

-- QuickBooks objects to void that could not be voided when the portal row was deleted (retried by the tick).
create table if not exists quickbooks_pending_voids (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('payment')),
  qb_id text not null,
  invoice_id uuid references invoices(id) on delete cascade,
  error text not null default '',
  created_at timestamptz not null default now(),
  unique (kind, qb_id)
);

-- On an existing QuickBooks setup, only payments recorded from now on are pushed (older ones were probably entered there by hand).
update integrations set config = config || jsonb_build_object('paymentsPushFrom', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
 where provider = 'quickbooks' and not (config ? 'paymentsPushFrom');

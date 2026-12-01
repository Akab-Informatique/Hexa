-- Billing settings like the client portal: editable email templates (invoice, credit note, reminder levels), the invoice
-- language per client. (invoices.number and credit_notes.number are already UNIQUE since 0008 / 0043.)
create table if not exists email_templates (
  key text not null,
  locale text not null check (locale in ('fr', 'en')),
  subject text not null,
  body text not null,
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (key, locale)
);

alter table clients add column if not exists invoice_lang text not null default 'fr';
do $$ begin
  alter table clients add constraint clients_invoice_lang_check check (invoice_lang in ('fr', 'en'));
exception when duplicate_object then null; end $$;

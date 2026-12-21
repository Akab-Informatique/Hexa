-- « À facturer » : suppression logique d'une ligne. La ligne reste en base (état 'deleted') pour que le temps, les contrats
-- et les dépenses ne la recréent jamais (index unique source + source_id) ; elle est filtrée partout où le travail à facturer est lu. Additif seulement.
alter table billing_items drop constraint if exists billing_items_status_check;
alter table billing_items add constraint billing_items_status_check check (status in ('pending', 'approved', 'excluded', 'invoiced', 'deleted'));
alter table billing_items add column if not exists deleted_at timestamptz;
alter table billing_items add column if not exists deleted_by uuid references users(id) on delete set null;

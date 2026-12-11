-- Lot B: administration fee, one invoice line per task (line <-> billing items link table), hourly rate set on a task.
alter table clients add column if not exists admin_fee_enabled boolean not null default true;
alter table invoices add column if not exists admin_fee_applies boolean not null default false;      -- only invoices created after this update can get the fee
alter table invoice_lines add column if not exists kind text not null default 'normal';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'invoice_lines_kind_check') then
    alter table invoice_lines add constraint invoice_lines_kind_check check (kind in ('normal', 'admin_fee'));
  end if;
end $$;

create table if not exists invoice_line_items (
  line_id uuid not null references invoice_lines(id) on delete cascade,
  billing_item_id uuid not null references billing_items(id),
  primary key (line_id, billing_item_id)
);
create index if not exists invoice_line_items_item_idx on invoice_line_items (billing_item_id);
insert into invoice_line_items (line_id, billing_item_id)
  select l.id, l.billing_item_id from invoice_lines l join billing_items b on b.id = l.billing_item_id where l.billing_item_id is not null
  on conflict do nothing;

-- A rate source 'task' (the hourly rate typed on the task itself).
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'billing_items'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%rate_source%' loop
    execute format('alter table billing_items drop constraint %I', c);
  end loop;
  alter table billing_items add constraint billing_items_rate_source_check check (rate_source is null or rate_source in ('task','contract','client','default','manual'));
end $$;

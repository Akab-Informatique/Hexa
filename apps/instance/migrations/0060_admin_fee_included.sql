-- Administration fee "included in the rates": each invoice keeps its fee mode. Additive only; existing invoices stay on their separate line (as issued).
alter table invoices add column if not exists admin_fee_mode text not null default 'line';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'invoices_admin_fee_mode_check') then
    alter table invoices add constraint invoices_admin_fee_mode_check check (admin_fee_mode in ('line', 'included'));
  end if;
end $$;

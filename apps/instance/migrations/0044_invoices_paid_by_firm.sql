-- "Invoice paid by the firm": when such a client's invoice goes out, a task (with the PDF) asks the client's resource person to pay it.
alter table clients add column if not exists invoices_paid_by_firm boolean not null default false;
alter table invoices add column if not exists firm_pay_task_id uuid references tasks(id) on delete set null;

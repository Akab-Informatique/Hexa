-- Indexes for foreign keys and filters that had none (each one lists the statement it serves).
-- Foreign keys without an index make every delete/update of the parent row scan the child table.

-- Void/delete an invoice releases its items: update billing_items ... where invoice_id = $1 (routes/invoicing.ts).
create index if not exists billing_items_invoice_idx on billing_items (invoice_id) where invoice_id is not null;
-- Contract screens/closing: count(*) / exists ... from billing_items where contract_id = $1 (routes/clients.ts); FK on delete set null.
create index if not exists billing_items_contract_idx on billing_items (contract_id) where contract_id is not null;
-- Client file: billing_items by client alone (the status index leads with status); FK to clients.
create index if not exists billing_items_client_idx on billing_items (client_id);
-- Overdue reminders and the QuickBooks tick: invoices where status = 'sent' and due_date < today.
create index if not exists invoices_status_due_idx on invoices (status, due_date);
-- Deleting a task cascades to its notifications (FK) and the due-soon tick writes them.
create index if not exists notifications_task_idx on notifications (task_id) where task_id is not null;
-- FKs "on delete set null" to tasks: deleting a task scanned these tables.
create index if not exists tasks_waits_for_idx on tasks (waits_for_id) where waits_for_id is not null;
create index if not exists auto_task_log_task_idx on auto_task_log (task_id) where task_id is not null;
create index if not exists invoices_firm_pay_task_idx on invoices (firm_pay_task_id) where firm_pay_task_id is not null;
create index if not exists day_task_pins_task_idx on day_task_pins (task_id);
-- Open-task counters (client list "open_tasks", meeting dashboard) and the hourly due-soon / overdue scans only look at tasks not done.
create index if not exists tasks_open_client_idx on tasks (client_id) where status <> 'done';
create index if not exists tasks_open_due_idx on tasks (due_date) where status <> 'done' and due_date is not null;
-- Resource person lookups (tracking filters, "my clients").
create index if not exists client_tracking_resource_idx on client_tracking (resource_id) where resource_id is not null;

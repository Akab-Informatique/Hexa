-- Excel time import: one batch per file, one row per imported line (to never import it twice and to undo), and remembered name choices. Additive only.
create table if not exists time_imports (
  id uuid primary key default gen_random_uuid(),
  file_name text not null,
  sha256 text not null,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  plan jsonb not null,
  totals jsonb not null,
  undone_at timestamptz,
  undone_by uuid references users(id) on delete set null
);
create index if not exists time_imports_sha_idx on time_imports (sha256) where undone_at is null;

-- entry_id and task_id have no foreign key: the trail stays when the entry is later removed by an administrator.
create table if not exists time_import_rows (
  id bigserial primary key,
  import_id uuid not null references time_imports(id) on delete cascade,
  row_no integer not null,
  fingerprint text not null,
  entry_id uuid not null,
  task_id uuid,
  active boolean not null default true          -- false once the batch is undone: the fingerprint is free again
);
create unique index if not exists time_import_rows_print_idx on time_import_rows (fingerprint) where active;
create index if not exists time_import_rows_import_idx on time_import_rows (import_id);
create index if not exists time_import_rows_entry_idx on time_import_rows (entry_id);

create table if not exists time_import_aliases (
  kind text not null check (kind in ('client', 'employee')),
  name_key text not null,
  target_id uuid not null,
  primary key (kind, name_key)
);

alter table timesheet_entries drop constraint if exists timesheet_entries_source_check;
alter table timesheet_entries add constraint timesheet_entries_source_check check (source in ('timer', 'manual', 'import'));

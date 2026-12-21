-- Fusion de tâches : la tâche source n'est pas effacée, elle est fermée (état 'done') et pointe vers la tâche cible.
-- Additif seulement : deux colonnes et un index. Les listes filtrent merged_into_id is null.
alter table tasks add column if not exists merged_into_id uuid references tasks(id) on delete set null;
alter table tasks add column if not exists merged_at timestamptz;
alter table tasks add column if not exists merged_by uuid references users(id) on delete set null;
create index if not exists tasks_merged_into_idx on tasks (merged_into_id) where merged_into_id is not null;

-- @mentions of colleagues in internal task notes (by user id) and a colleague tagged on a checklist point. Additive only.
create table if not exists task_note_mentions (
  note_id uuid not null references task_notes(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (note_id, user_id)
);
create index if not exists task_note_mentions_user_idx on task_note_mentions (user_id);
alter table task_checklist add column if not exists assignee_user_id uuid references users(id) on delete set null;
create index if not exists task_checklist_assignee_idx on task_checklist (assignee_user_id) where assignee_user_id is not null;

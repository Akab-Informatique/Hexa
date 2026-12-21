-- Lot D: task type (standard / impot), a readable task number (#123) and an optional task hourly rate. Additive only.
alter table tasks add column if not exists task_type text not null default 'standard';
alter table tasks drop constraint if exists tasks_task_type_check;
alter table tasks add constraint tasks_task_type_check check (task_type in ('standard', 'impot'));
create index if not exists tasks_task_type_idx on tasks (task_type) where task_type <> 'standard';

alter table tasks add column if not exists hourly_rate numeric(10, 2) check (hourly_rate is null or hourly_rate >= 0);

create sequence if not exists tasks_number_seq;
alter table tasks add column if not exists number integer;
-- Existing tasks are numbered in order of creation (after any number already given).
with n as (
  select id, coalesce((select max(number) from tasks), 0) + row_number() over (order by created_at, id) as rn from tasks where number is null
)
update tasks t set number = n.rn from n where t.id = n.id;
select setval('tasks_number_seq', greatest((select coalesce(max(number), 0) from tasks), 1), (select count(*) > 0 from tasks where number is not null));
alter table tasks alter column number set default nextval('tasks_number_seq');
create unique index if not exists tasks_number_uidx on tasks (number);

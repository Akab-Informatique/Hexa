-- In-app notifications (generic: kind + link). First use: a task is 48 h from its due date.
create table if not exists notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  kind text not null,
  title text not null,
  body text not null default '',
  link text not null default '',
  task_id uuid references tasks(id) on delete cascade,
  client_id uuid,
  dedupe_key text,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create unique index if not exists notifications_dedupe_idx on notifications (user_id, dedupe_key) where dedupe_key is not null;
create index if not exists notifications_user_idx on notifications (user_id, read_at, created_at desc);

-- A resource person is always a portal user: link the imported free-text names to the one active staff user they match
-- (trimmed, case- and accent-insensitive; whole name or first name; only when exactly one user matches), then clear the text.
with norm as (
  select id, translate(lower(trim(name)), 'àâäáãçéèêëíìîïñóòôöõúùûüýÿ', 'aaaaaceeeeiiiinooooouuuuyy') as n from users where kind = 'staff' and active
), cand as (
  select t.client_id, u.id as user_id,
         count(*) over (partition by t.client_id) as hits
    from client_tracking t
    join norm u on u.n = translate(lower(trim(t.resource_label)), 'àâäáãçéèêëíìîïñóòôöõúùûüýÿ', 'aaaaaceeeeiiiinooooouuuuyy')
                or split_part(u.n, ' ', 1) = translate(lower(trim(t.resource_label)), 'àâäáãçéèêëíìîïñóòôöõúùûüýÿ', 'aaaaaceeeeiiiinooooouuuuyy')
   where t.resource_id is null and trim(coalesce(t.resource_label, '')) <> ''
)
update client_tracking t set resource_id = c.user_id, resource_label = ''
  from cand c where c.client_id = t.client_id and c.hits = 1;

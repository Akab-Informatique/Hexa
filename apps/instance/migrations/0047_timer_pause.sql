-- Pausing a task timer: while paused_at is set the clock is frozen; resuming moves started_at forward by the paused duration.
alter table task_timers add column if not exists paused_at timestamptz;

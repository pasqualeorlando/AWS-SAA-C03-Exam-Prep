-- SAA-C03 Exam Simulator schema.
-- Run once in the Supabase dashboard: SQL Editor > New query > paste > Run.

-- Question bank. Readable only by signed-in users; written only by the upload script (secret key).
create table if not exists public.questions (
  id          integer primary key,
  question    text    not null,
  options     jsonb   not null,          -- [{"key":"A","text":"..."}, ...]
  answer      text[]  not null,          -- e.g. {B} or {B,D}
  explanation text    not null default ''
);

alter table public.questions enable row level security;

drop policy if exists "Signed-in users can read questions" on public.questions;
create policy "Signed-in users can read questions"
  on public.questions for select
  to authenticated
  using (true);

-- Completed exams, one row per exam. Each user only sees their own rows.
create table if not exists public.exams (
  id            uuid        primary key,
  user_id       uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  started_at    timestamptz not null,
  finished_at   timestamptz not null,
  duration_min  integer     not null,
  pass_pct      integer     not null,
  time_up       boolean     not null default false,
  time_used_sec integer,                 -- time on the exam screen, excluding pauses
  question_ids  integer[]   not null,    -- question ids in the order they were shown
  answers       jsonb       not null,    -- {"0":["A"], "3":["B","D"]} keyed by position
  flags         integer[]   not null default '{}',
  total         integer     not null,
  correct       integer     not null,
  unanswered    integer     not null
);

-- Added later (pause support). Safe to re-run on an existing database.
alter table public.exams add column if not exists time_used_sec integer;

create index if not exists exams_user_finished_idx on public.exams (user_id, finished_at);

alter table public.exams enable row level security;

drop policy if exists "Users read own exams" on public.exams;
create policy "Users read own exams"
  on public.exams for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users insert own exams" on public.exams;
create policy "Users insert own exams"
  on public.exams for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

-- Explicit privileges: nothing for anonymous visitors.
revoke all on public.questions from anon;
revoke all on public.exams from anon;
grant select on public.questions to authenticated;
grant select, insert on public.exams to authenticated;

-- The upload script uses the secret key (service_role). Newer projects don't grant
-- table privileges to it automatically, so grant them explicitly.
grant select, insert, update on public.questions to service_role;
grant select, insert on public.exams to service_role;

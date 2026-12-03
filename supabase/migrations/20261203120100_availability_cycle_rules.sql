-- =============================================================================
-- Availability and cycle rules (2026-12-03, pre-Spring backlog B36 + B37).
--
-- 1. board_interview_prefs.availability_text (what a board member typed in the
--    availability box; it may name students) is readable by its owner only.
--    Row rules are per row, so this uses column privileges: signed-in users keep
--    SELECT on every other column (who has sent, each limit: the Ops Hub's
--    board view, pairing and the booking emails read those for everyone) and
--    lose SELECT on availability_text. The owner reads their own row, text
--    included, through my_interview_prefs(). No app reader needs anyone else's
--    text (pairing uses board_free_ranges and max_interviews), so admins do not
--    get it either. The save goes through save_my_interview_prefs(): Postgres
--    needs SELECT on a column to overwrite it in an upsert (ON CONFLICT DO
--    UPDATE reading EXCLUDED), so the Ops Hub's old upsert of the text is
--    refused once this file is applied. The Ops Hub calls the function when it
--    exists and falls back to the upsert when it does not.
--    NOTE: if 20261013090300_interview_flow.sql is ever run again it grants
--    table-wide SELECT back; run this file again after it. A column added to
--    board_interview_prefs later needs its own column grant here.
-- 2. board_conflicts ("Students I know") gets one row per owner, cycle and
--    name (trimmed, inner spaces folded, case ignored: the same match the
--    Ops Hub's save makes). Existing duplicates are removed first, keeping the
--    oldest row of each.
-- 3. cycle_application_count(cycle): admin only, the true number of
--    applications in a cycle in any status (drafts too). Staff row rules show
--    only submitted applications, so the Cycle settings page could not see a
--    started one. Returns a count only, never rows.
-- 4. Date order on cycles: interviews start on or after the deadline's day
--    (Eastern), and the decision date is on or after the last interview day.
--    Added NOT VALID, then validated only when every existing row passes (else
--    it stays not valid with a notice, so this file never fails on old rows;
--    new and changed rows are always checked).
--
-- Additive. Safe to run twice. NOT applied by the build.
-- ORDER MATTERS: deploy the app code that ships with this file FIRST, then
-- apply this file. The older Ops Hub code selects and upserts
-- availability_text directly, so applying this file before the new code is
-- live would break the Availability page for every board member. The new code
-- works both before and after this file (it calls the functions when they
-- exist and falls back when they do not). Until it is applied the apps keep
-- today's behaviour: the availability page reads its own text straight from
-- the table, the duplicate check on "Students I know" stays in the app only,
-- the Cycle settings page counts the submitted applications it can see (and
-- still refuses Unpublish once applications have opened), and the date order
-- is checked by the page only.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. availability_text: the owner only
-- -----------------------------------------------------------------------------

-- Every column but availability_text, for signed-in users (row rules unchanged:
-- staff read every row of these columns).
revoke select on public.board_interview_prefs from authenticated;
revoke select (availability_text) on public.board_interview_prefs from authenticated;
grant select (cycle_id, user_id, max_interviews, availability_sent_at, updated_at)
  on public.board_interview_prefs to authenticated;

-- The signed-in board member's own prefs for a cycle: limit, typed text, sent
-- time. Zero rows when they have none (or are not staff). Security definer so it
-- can read the text column the caller has no column privilege on; it only ever
-- returns the caller's own row.
create or replace function public.my_interview_prefs(p_cycle_id uuid)
returns table (max_interviews smallint, availability_text text, availability_sent_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select p.max_interviews, p.availability_text, p.availability_sent_at
  from public.board_interview_prefs p
  where p.cycle_id = p_cycle_id
    and p.user_id = (select auth.uid())
    and (select public.is_staff());
$$;

revoke all on function public.my_interview_prefs(uuid) from public, anon;
grant execute on function public.my_interview_prefs(uuid) to authenticated, service_role;

-- The signed-in staff member saves their own limit and typed text for a cycle,
-- and stamps the sent time when p_send is true (otherwise an earlier sent time
-- stays). Returns the row's sent time. Security definer because the caller has
-- no SELECT on the text column, which an upsert needs; it only ever writes the
-- caller's own row (the same rule as the table's own-row write policies).
-- Errors: not_allowed (42501) when the caller is not staff. The table's checks
-- still apply (limit 1 to 50, text up to 2,000 characters).
create or replace function public.save_my_interview_prefs(p_cycle_id uuid, p_max integer, p_text text, p_send boolean)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_sent timestamptz;
begin
  if v_uid is null or not (select public.is_staff()) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  insert into public.board_interview_prefs as p (cycle_id, user_id, max_interviews, availability_text, availability_sent_at)
  values (p_cycle_id, v_uid, p_max::smallint, nullif(btrim(coalesce(p_text, '')), ''), case when p_send then now() end)
  on conflict (cycle_id, user_id) do update
    set max_interviews = excluded.max_interviews,
        availability_text = excluded.availability_text,
        -- A plain save keeps the time of an earlier Send.
        availability_sent_at = coalesce(excluded.availability_sent_at, p.availability_sent_at)
  returning p.availability_sent_at into v_sent;
  return v_sent;
end;
$$;

revoke all on function public.save_my_interview_prefs(uuid, integer, text, boolean) from public, anon;
grant execute on function public.save_my_interview_prefs(uuid, integer, text, boolean) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. board_conflicts: one row per owner, cycle and name
-- -----------------------------------------------------------------------------

-- Duplicates by the same match the unique index uses; the oldest row of each
-- stays (created_at, then id, so a tie still keeps exactly one).
delete from public.board_conflicts c
using (
  select id,
         row_number() over (
           partition by cycle_id, user_id, lower(btrim(regexp_replace(name, '\s+', ' ', 'g')))
           order by created_at asc, id asc) as n
  from public.board_conflicts
) d
where d.id = c.id and d.n > 1;

create unique index if not exists board_conflicts_one_name
  on public.board_conflicts (cycle_id, user_id, lower(btrim(regexp_replace(name, '\s+', ' ', 'g'))));

-- -----------------------------------------------------------------------------
-- 3. cycle_application_count: admin only
-- -----------------------------------------------------------------------------

-- Admin only: how many applications the cycle has, in any status (a started
-- draft counts). A count, never rows. Errors: not_allowed (42501).
create or replace function public.cycle_application_count(p_cycle uuid)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(public.app_role() = 'admin', false) is not true
     and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  return (select count(*)::integer from public.applications a where a.cycle_id = p_cycle);
end;
$$;

revoke all on function public.cycle_application_count(uuid) from public, anon;
grant execute on function public.cycle_application_count(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. Date order on cycles
-- -----------------------------------------------------------------------------

-- The deadline's day is its Eastern day, the same day the Cycle settings page shows.
alter table public.cycles drop constraint if exists cycles_interviews_after_deadline;
alter table public.cycles add constraint cycles_interviews_after_deadline check (
  interview_start is null or closes_at is null
  or interview_start >= (closes_at at time zone 'America/New_York')::date) not valid;

alter table public.cycles drop constraint if exists cycles_decision_after_interviews;
alter table public.cycles add constraint cycles_decision_after_interviews check (
  decision_date is null or interview_end is null or decision_date >= interview_end) not valid;

-- Validate each only when every existing row already passes.
do $$
begin
  if exists (select 1 from public.cycles
             where not (interview_start is null or closes_at is null
                        or interview_start >= (closes_at at time zone 'America/New_York')::date)) then
    raise notice 'cycles_interviews_after_deadline left NOT VALID: an existing cycle starts interviews before its deadline';
  else
    alter table public.cycles validate constraint cycles_interviews_after_deadline;
  end if;
  if exists (select 1 from public.cycles
             where not (decision_date is null or interview_end is null or decision_date >= interview_end)) then
    raise notice 'cycles_decision_after_interviews left NOT VALID: an existing cycle decides before its last interview';
  else
    alter table public.cycles validate constraint cycles_decision_after_interviews;
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Final check: raises (and rolls everything back) if a rule is broken
-- -----------------------------------------------------------------------------

do $$
begin
  -- Signed-in users cannot read the typed text directly, and can read the rest.
  if has_column_privilege('authenticated', 'public.board_interview_prefs', 'availability_text', 'select') then
    raise exception 'signed-in users can still read board_interview_prefs.availability_text';
  end if;
  if not has_column_privilege('authenticated', 'public.board_interview_prefs', 'availability_sent_at', 'select')
     or not has_column_privilege('authenticated', 'public.board_interview_prefs', 'max_interviews', 'select') then
    raise exception 'signed-in users lost the board_interview_prefs columns the Ops Hub reads';
  end if;
  -- anon has nothing on the new functions; both keep search_path = ''.
  if has_function_privilege('anon', 'public.my_interview_prefs(uuid)', 'execute')
     or has_function_privilege('anon', 'public.save_my_interview_prefs(uuid, integer, text, boolean)', 'execute')
     or has_function_privilege('anon', 'public.cycle_application_count(uuid)', 'execute') then
    raise exception 'anon can run a new function';
  end if;
  if exists (select 1 from pg_proc p
             where p.pronamespace = 'public'::regnamespace
               and p.proname in ('my_interview_prefs', 'save_my_interview_prefs', 'cycle_application_count')
               and not coalesce(p.proconfig @> array['search_path=""'], false)) then
    raise exception 'a new function is missing search_path = ''''';
  end if;
  if to_regclass('public.board_conflicts_one_name') is null then
    raise exception 'board_conflicts_one_name is missing';
  end if;
end;
$$;

commit;

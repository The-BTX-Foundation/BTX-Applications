-- =============================================================================
-- Interview question writes (2026-12-03, backlog B32): a drag on the Ops Hub's
-- Interview questions page moves a question in ONE transaction.
--
-- Until now a drag was a run of separate one-place moves, each its own set of
-- updates: a failure part way left the group half moved. This adds
-- reorder_interview_questions(p_cycle, p_key, p_ids), which sets the order of
-- one group (a cycle's questions for one rubric criterion; p_key null = "To
-- close") in one transaction:
--   - admin only, the same rule as the table's write policy
--     (interview_questions_write_admin: public.app_role() = 'admin'), or the
--     service role; anyone else gets not_allowed (42501);
--   - p_ids must be EXACTLY the group's question ids, each once. Anything else
--     (a stale list: a question added, removed or moved to another group since
--     the page read it, a duplicate, a missing id) is refused with
--     questions_changed (40001) and nothing moves, so a stale list can neither
--     drop nor duplicate a row;
--   - the group's existing positions are handed out again in the new order
--     (made distinct, keeping the group's place among the others), exactly as
--     the app's one-place move did. Returns how many rows changed position.
-- SECURITY INVOKER: it runs as the caller, so the table's row-level security
-- still applies to every read and write; the explicit admin check only turns a
-- silent "zero rows" into a clear refusal. The group's rows are locked first,
-- so two drags at once run one after the other.
--
-- Nothing else changes. seed_starter_questions() already returns how many it
-- added (20261013090300_interview_flow.sql); the app now shows that number.
--
-- Additive. Safe to run twice (create or replace). NOT applied by the build: an
-- admin applies it before go-live. Until it is applied, the app's reorder call
-- gets "function not found" (PGRST202 / 42883) and falls back on the server to
-- the one-place moves it made before (lib/interview-flow-db.ts reorderQuestion),
-- so the page keeps working, just not in one transaction.
-- =============================================================================

begin;

create or replace function public.reorder_interview_questions(p_cycle uuid, p_key text, p_ids uuid[])
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_have uuid[];
  v_pos  integer[];
  v_n    integer;
  i      integer;
begin
  if coalesce(public.app_role() = 'admin', false) is not true
     and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'not_allowed' using errcode = '42501';
  end if;

  -- Lock the group's rows so two reorders (or a reorder and an edit) do not interleave.
  perform 1
  from public.interview_questions q
  where q.cycle_id = p_cycle and q.criterion_key is not distinct from p_key
  for update;

  select coalesce(array_agg(q.id order by q.id), '{}'),
         coalesce(array_agg(q.position::integer order by q.position, q.created_at, q.id), '{}')
    into v_have, v_pos
  from public.interview_questions q
  where q.cycle_id = p_cycle and q.criterion_key is not distinct from p_key;

  -- Exactly the group's ids, each once, or nothing moves.
  if p_ids is null
     or array_position(p_ids, null) is not null
     or cardinality(p_ids) <> cardinality(v_have)
     or (select count(distinct x) from unnest(p_ids) as x) <> cardinality(p_ids)
     or (select coalesce(array_agg(x order by x), '{}') from unnest(p_ids) as x) <> v_have then
    raise exception 'questions_changed' using errcode = '40001';
  end if;

  -- Positions may repeat; make them distinct while keeping the group's place among the others.
  for i in 2 .. coalesce(array_length(v_pos, 1), 0) loop
    if v_pos[i] <= v_pos[i - 1] then
      v_pos[i] := v_pos[i - 1] + 1;
    end if;
  end loop;

  update public.interview_questions q
     set position = v_pos[o.n::integer]::smallint
    from unnest(p_ids) with ordinality as o(id, n)
   where q.id = o.id
     and q.cycle_id = p_cycle
     and q.position is distinct from v_pos[o.n::integer]::smallint;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

comment on function public.reorder_interview_questions(uuid, text, uuid[]) is
  'Admin only: sets the order of one group of a cycle''s interview questions (p_key null = "To close") in one transaction. '
  'p_ids must be exactly the group''s ids, each once (else questions_changed, nothing moves). Security invoker: RLS applies.';

revoke all on function public.reorder_interview_questions(uuid, text, uuid[]) from public, anon;
grant execute on function public.reorder_interview_questions(uuid, text, uuid[]) to authenticated, service_role;

commit;

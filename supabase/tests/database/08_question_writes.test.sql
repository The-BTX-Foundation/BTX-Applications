-- Interview question writes (20261203120000): reorder_interview_questions()
-- sets one group's order in one transaction, admins only, and refuses any list
-- that is not exactly the group's ids. Also: a retried add with the same id is
-- a duplicate key (23505), which the app counts as success.
-- Run with: npx supabase test db
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();

-- ---- helpers (rolled back with the test) -----------------------------------
create schema tests;
create function tests.new_user(p_email text, p_role text) returns uuid language plpgsql security definer set search_path = public, auth as $$
declare v uuid := gen_random_uuid();
begin
  insert into auth.users (instance_id, id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  values ('00000000-0000-0000-0000-000000000000', v, 'authenticated', 'authenticated', p_email,
          '{"provider":"email"}', '{}', now(), now());
  if p_role <> 'applicant' then
    update auth.users set raw_app_meta_data = raw_app_meta_data || jsonb_build_object('role', p_role) where id = v;
  end if;
  return v;
end $$;
create function tests.login(p_email text) returns void language plpgsql security definer set search_path = public, auth as $$
declare u auth.users%rowtype;
begin
  select * into u from auth.users where email = p_email;
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', u.id, 'role', 'authenticated', 'email', u.email,
    'app_metadata', u.raw_app_meta_data)::text, true);
end $$;
-- A group's question texts in the order the app reads them (position, created_at, id).
create function tests.order_of(p_key text) returns text[] language sql security definer set search_path = public as $$
  select coalesce(array_agg(q.text order by q.position, q.created_at, q.id), '{}')
  from public.interview_questions q
  where q.cycle_id = '81111111-1111-1111-1111-111111111111' and q.criterion_key is not distinct from p_key $$;
grant usage on schema tests to authenticated, anon;
grant execute on all functions in schema tests to authenticated, anon;

-- ---- setup -------------------------------------------------------------------
select tests.new_user('admin8@t.test', 'admin');
select tests.new_user('ana8@t.test', 'board');
insert into public.cycles (id, term, year, status, award_name, award_amount_cents, opens_at, closes_at, interview_start, interview_end)
values ('81111111-1111-1111-1111-111111111111', 'Reorder test', 2032, 'draft', 'Legacy', 200000, null, null, null, null);
insert into public.rubric_criteria (cycle_id, key, name, weight, position) values
  ('81111111-1111-1111-1111-111111111111', 'community', 'Community engagement and values', 50, 1),
  ('81111111-1111-1111-1111-111111111111', 'passion',   'Passion and motivation',          50, 2);
insert into public.interview_questions (id, cycle_id, criterion_key, position, text) values
  ('8a000000-0000-0000-0000-000000000001', '81111111-1111-1111-1111-111111111111', 'community', 1, 'C1'),
  ('8a000000-0000-0000-0000-000000000002', '81111111-1111-1111-1111-111111111111', 'community', 2, 'C2'),
  ('8a000000-0000-0000-0000-000000000003', '81111111-1111-1111-1111-111111111111', 'community', 2, 'C3'),
  ('8b000000-0000-0000-0000-000000000001', '81111111-1111-1111-1111-111111111111', 'passion',   4, 'P1'),
  ('8c000000-0000-0000-0000-000000000001', '81111111-1111-1111-1111-111111111111', null,        5, 'X1'),
  ('8c000000-0000-0000-0000-000000000002', '81111111-1111-1111-1111-111111111111', null,        6, 'X2');

-- ---- the function itself -------------------------------------------------------
select is((select prosecdef from pg_proc where oid = 'public.reorder_interview_questions(uuid,text,uuid[])'::regprocedure),
  false, 'reorder_interview_questions is security invoker');
select is(has_function_privilege('anon', 'public.reorder_interview_questions(uuid,text,uuid[])', 'execute'),
  false, 'anon cannot run reorder_interview_questions');
select is(has_function_privilege('authenticated', 'public.reorder_interview_questions(uuid,text,uuid[])', 'execute'),
  true, 'signed-in people can call it (the admin check is inside)');

-- ---- who may reorder -----------------------------------------------------------
select tests.login('ana8@t.test'); set local role authenticated;
select throws_ok($$ select public.reorder_interview_questions('81111111-1111-1111-1111-111111111111', 'community',
  array['8a000000-0000-0000-0000-000000000003', '8a000000-0000-0000-0000-000000000002', '8a000000-0000-0000-0000-000000000001']::uuid[]) $$,
  '42501', 'not_allowed', 'a board member without admin rights cannot reorder');
reset role;
select is(tests.order_of('community'), array['C1', 'C2', 'C3'], 'the refused reorder moved nothing');

-- ---- an admin reorders in one go -------------------------------------------------
select tests.login('admin8@t.test'); set local role authenticated;
select is(public.reorder_interview_questions('81111111-1111-1111-1111-111111111111', 'community',
  array['8a000000-0000-0000-0000-000000000003', '8a000000-0000-0000-0000-000000000001', '8a000000-0000-0000-0000-000000000002']::uuid[]),
  3, 'an admin moves the last question to the top (3 rows change place)');
reset role;
select is(tests.order_of('community'), array['C3', 'C1', 'C2'], 'the group is in the new order');
select is((select array_agg(position order by position) from public.interview_questions
           where cycle_id = '81111111-1111-1111-1111-111111111111' and criterion_key = 'community'),
  array[1, 2, 3]::smallint[], 'repeated positions were made distinct, keeping the group''s place');
select is(tests.order_of('passion'), array['P1'], 'other groups are untouched');
select is((select position from public.interview_questions where id = '8b000000-0000-0000-0000-000000000001'),
  4::smallint, 'another group''s position is untouched');

select tests.login('admin8@t.test'); set local role authenticated;
select is(public.reorder_interview_questions('81111111-1111-1111-1111-111111111111', 'community',
  array['8a000000-0000-0000-0000-000000000003', '8a000000-0000-0000-0000-000000000001', '8a000000-0000-0000-0000-000000000002']::uuid[]),
  0, 'the same order again changes nothing');

-- "To close" (key null) is its own group.
select is(public.reorder_interview_questions('81111111-1111-1111-1111-111111111111', null,
  array['8c000000-0000-0000-0000-000000000002', '8c000000-0000-0000-0000-000000000001']::uuid[]),
  2, 'an admin reorders the "To close" group');
reset role;
select is(tests.order_of(null), array['X2', 'X1'], 'the "To close" group is in the new order');

-- ---- a stale list is refused whole ---------------------------------------------
select tests.login('admin8@t.test'); set local role authenticated;
select throws_ok($$ select public.reorder_interview_questions('81111111-1111-1111-1111-111111111111', 'community',
  array['8a000000-0000-0000-0000-000000000001', '8a000000-0000-0000-0000-000000000002']::uuid[]) $$,
  '40001', 'questions_changed', 'a list missing a question is refused');
select throws_ok($$ select public.reorder_interview_questions('81111111-1111-1111-1111-111111111111', 'community',
  array['8a000000-0000-0000-0000-000000000001', '8a000000-0000-0000-0000-000000000001', '8a000000-0000-0000-0000-000000000002']::uuid[]) $$,
  '40001', 'questions_changed', 'a list with a question twice is refused');
select throws_ok($$ select public.reorder_interview_questions('81111111-1111-1111-1111-111111111111', 'community',
  array['8a000000-0000-0000-0000-000000000001', '8a000000-0000-0000-0000-000000000002', '8a000000-0000-0000-0000-000000000003', '8b000000-0000-0000-0000-000000000001']::uuid[]) $$,
  '40001', 'questions_changed', 'a list with a question from another group is refused');
select throws_ok($$ select public.reorder_interview_questions('81111111-1111-1111-1111-111111111111', 'community',
  array['8a000000-0000-0000-0000-000000000001', '8a000000-0000-0000-0000-000000000002', null]::uuid[]) $$,
  '40001', 'questions_changed', 'a list with an empty id is refused');
select throws_ok($$ select public.reorder_interview_questions('81111111-1111-1111-1111-111111111111', 'community', null) $$,
  '40001', 'questions_changed', 'no list is refused');
reset role;
select is(tests.order_of('community'), array['C3', 'C1', 'C2'], 'the refused lists moved nothing');

-- ---- a retried add with the same id ----------------------------------------------
select tests.login('admin8@t.test'); set local role authenticated;
select lives_ok($$ insert into public.interview_questions (id, cycle_id, criterion_key, position, text)
  values ('8a000000-0000-0000-0000-0000000000aa', '81111111-1111-1111-1111-111111111111', 'community', 7, 'Made in the browser') $$,
  'an admin adds a question with an id the browser made');
select throws_ok($$ insert into public.interview_questions (id, cycle_id, criterion_key, position, text)
  values ('8a000000-0000-0000-0000-0000000000aa', '81111111-1111-1111-1111-111111111111', 'community', 8, 'Made in the browser') $$,
  '23505', null, 'the same add again is a duplicate key (the app counts it as saved)');
reset role;
select is((select count(*) from public.interview_questions where text = 'Made in the browser'), 1::bigint, 'no twin');

select * from finish();
rollback;

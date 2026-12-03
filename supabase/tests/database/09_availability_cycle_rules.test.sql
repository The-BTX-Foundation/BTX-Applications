-- Availability and cycle rules (20261203120100): the typed availability text
-- is the owner's only, one "Students I know" row per name, the admin-only
-- application count, and the date order on cycles.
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
create function tests.uid(p_email text) returns uuid language sql security definer set search_path = public, auth as $$
  select id from auth.users where email = p_email $$;
grant usage on schema tests to authenticated, anon;
grant execute on all functions in schema tests to authenticated, anon;

-- Keep any locally seeded cycle out of the way.
update public.cycles set status = 'archived' where status = 'published';

-- ---- setup -------------------------------------------------------------------
select tests.new_user('admin@t.test', 'admin');
select tests.new_user('ana@t.test', 'board');
select tests.new_user('ben@t.test', 'board');
select tests.new_user('ada@terpmail.umd.edu', 'applicant');
select tests.new_user('bea@terpmail.umd.edu', 'applicant');
insert into public.staff_profiles (user_id, display_name, initials) values
  (tests.uid('admin@t.test'), 'Zed Admin', 'ZA'),
  (tests.uid('ana@t.test'), 'Ana Board', 'AB'),
  (tests.uid('ben@t.test'), 'Ben Board', 'BB');
-- Deadline Sat 2030-10-12 11:59 PM Eastern (03:59 UTC on the 13th), interviews 15 to 17, decision the 20th.
insert into public.cycles (id, term, year, status, award_name, award_amount_cents, opens_at, closes_at, interview_start, interview_end, decision_date)
values ('11111111-1111-1111-1111-111111111111', 'Test Open', 2030, 'published', 'Legacy', 200000,
        '2030-09-01 00:00-04', '2030-10-12 23:59-04', '2030-10-15', '2030-10-17', '2030-10-20');
-- One submitted application and one started draft.
insert into public.applications (cycle_id, user_id, terpmail, full_name, status, applicant_code, submitted_at, agreed_true) values
  ('11111111-1111-1111-1111-111111111111', tests.uid('ada@terpmail.umd.edu'), 'ada@terpmail.umd.edu', 'Ada Okafor', 'submitted', 'APP-2030-00001', now(), true);
insert into public.applications (cycle_id, user_id, terpmail, full_name) values
  ('11111111-1111-1111-1111-111111111111', tests.uid('bea@terpmail.umd.edu'), 'bea@terpmail.umd.edu', 'Bea Lin');

-- ---- a. availability text: the owner only --------------------------------------
select tests.login('ana@t.test'); set local role authenticated;
select lives_ok($$ insert into public.board_interview_prefs (cycle_id, user_id, max_interviews, availability_text, availability_sent_at)
  values ('11111111-1111-1111-1111-111111111111', tests.uid('ana@t.test'), 4, 'Not Tuesday, I know Ada Okafor', now()) $$,
  'a board member saves her limit and text');
select lives_ok($$ select public.save_my_interview_prefs('11111111-1111-1111-1111-111111111111', 5, 'Evenings only', false) $$,
  'the save function overwrites her limit and text (a direct upsert of the text is refused without SELECT on it)');
select is((select availability_text from public.my_interview_prefs('11111111-1111-1111-1111-111111111111')), 'Evenings only',
  'the owner reads her own text through my_interview_prefs');
select is((select max_interviews from public.my_interview_prefs('11111111-1111-1111-1111-111111111111')), 5::smallint,
  'and her own limit');
select throws_ok($$ select availability_text from public.board_interview_prefs $$, '42501', null,
  'nobody reads the text column directly, the owner included');

reset role; select tests.login('ben@t.test'); set local role authenticated;
select is((select count(*) from public.board_interview_prefs), 1::bigint, 'another board member still sees that a row exists');
select is((select max_interviews from public.board_interview_prefs where user_id = tests.uid('ana@t.test')), 5::smallint,
  'and reads its limit (pairing needs it)');
select isnt((select availability_sent_at from public.board_interview_prefs where user_id = tests.uid('ana@t.test')), null,
  'and its sent time (who has sent)');
select throws_ok($$ select availability_text from public.board_interview_prefs $$, '42501', null,
  'another board member cannot read the text');
select is((select count(*) from public.my_interview_prefs('11111111-1111-1111-1111-111111111111')), 0::bigint,
  'my_interview_prefs never returns someone else''s row');

reset role; select tests.login('admin@t.test'); set local role authenticated;
select throws_ok($$ select availability_text from public.board_interview_prefs $$, '42501', null,
  'an admin cannot read anyone''s text either');

reset role; select tests.login('ada@terpmail.umd.edu'); set local role authenticated;
select is((select count(*) from public.my_interview_prefs('11111111-1111-1111-1111-111111111111')), 0::bigint,
  'an applicant gets nothing from my_interview_prefs');

-- ---- b. students I know: one row per name ---------------------------------------
reset role; select tests.login('ana@t.test'); set local role authenticated;
select lives_ok($$ insert into public.board_conflicts (cycle_id, name) values ('11111111-1111-1111-1111-111111111111', 'Ada Okafor') $$,
  'a board member adds a name');
select throws_ok($$ insert into public.board_conflicts (cycle_id, name) values ('11111111-1111-1111-1111-111111111111', '  ada   OKAFOR ') $$,
  '23505', null, 'the same name again (spaces and case aside) is refused as a duplicate');
reset role; select tests.login('ben@t.test'); set local role authenticated;
select lives_ok($$ insert into public.board_conflicts (cycle_id, name) values ('11111111-1111-1111-1111-111111111111', 'Ada Okafor') $$,
  'another board member can list the same student');
reset role;
select ok((select indisunique from pg_index where indexrelid = 'public.board_conflicts_one_name'::regclass),
  'the one-name index is unique');

-- ---- c. cycle_application_count --------------------------------------------------
select tests.login('admin@t.test'); set local role authenticated;
select is((select count(*) from public.applications where cycle_id = '11111111-1111-1111-1111-111111111111'), 1::bigint,
  'an admin''s table read sees only the submitted application');
select is(public.cycle_application_count('11111111-1111-1111-1111-111111111111'), 2,
  'cycle_application_count counts the started draft too');
reset role; select tests.login('ana@t.test'); set local role authenticated;
select throws_ok($$ select public.cycle_application_count('11111111-1111-1111-1111-111111111111') $$, '42501', null,
  'a board member without admin rights cannot count');
reset role; select tests.login('ada@terpmail.umd.edu'); set local role authenticated;
select throws_ok($$ select public.cycle_application_count('11111111-1111-1111-1111-111111111111') $$, '42501', null,
  'an applicant cannot count');
reset role;
select ok(not has_function_privilege('anon', 'public.cycle_application_count(uuid)', 'execute'), 'anon cannot run it');

-- ---- d. date order on cycles -------------------------------------------------------
select throws_ok($$ update public.cycles set interview_start = '2030-10-11' where id = '11111111-1111-1111-1111-111111111111' $$,
  '23514', null, 'interviews cannot start before the deadline''s day');
select lives_ok($$ update public.cycles set interview_start = '2030-10-12' where id = '11111111-1111-1111-1111-111111111111' $$,
  'interviews may start on the deadline''s Eastern day (the UTC date is the 13th)');
select throws_ok($$ update public.cycles set decision_date = '2030-10-16' where id = '11111111-1111-1111-1111-111111111111' $$,
  '23514', null, 'the decision cannot come before the last interview');
select lives_ok($$ update public.cycles set decision_date = '2030-10-17' where id = '11111111-1111-1111-1111-111111111111' $$,
  'the decision may be on the last interview day');
select lives_ok($$ update public.cycles set decision_date = null, interview_end = null where id = '11111111-1111-1111-1111-111111111111' $$,
  'empty dates are fine (a draft may be half set)');

select * from finish();
rollback;

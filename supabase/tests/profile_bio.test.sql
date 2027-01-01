begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create function pg_temp.uid(n integer) returns uuid language sql immutable as $$
  select ('b1041000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.login(n integer) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.uid(n)::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', pg_temp.uid(n), 'role', 'authenticated', 'session_id', pg_temp.uid(100 + n)
  )::text, true);
end;
$$;

-- Students 1 and 2 share verified profiles. Student 3 shares an unverified
-- profile. Student 4 stays hidden. Only 5 is an admin.
insert into auth.users(id, email, email_confirmed_at, raw_app_meta_data)
select pg_temp.uid(n), 'profile-bio-' || n || case when n = 3 then '@example.org' else '@sfu.ca' end,
  now(), '{"provider":"email"}'::jsonb from generate_series(1, 5) n;
insert into auth.sessions(id, user_id, created_at, updated_at)
select pg_temp.uid(100 + n), pg_temp.uid(n), now(), now() from generate_series(1, 5) n;
update public.profiles p set display_name = 'Bio fixture ' || n, is_discoverable = n <> 4
from generate_series(1, 5) n where p.id = pg_temp.uid(n);
select safety_private.assign_staff_role(pg_temp.uid(5), 'admin', true, 'Profile bio test fixture');

select ok(not has_column_privilege('anon', 'public.profiles', 'bio', 'select,update'),
  'Anonymous clients have no bio access');
set local role authenticated;
select pg_temp.login(1);
select ok((select bio is null and onboarding_completed_at is not null from public.profiles where id = auth.uid()),
  'Onboarding does not require a bio');
update public.profiles set bio = repeat(chr(129437), 150) where id = auth.uid();
select is((select bio from public.profiles where id = auth.uid()), repeat(chr(129437), 150),
  '150 supplementary Unicode characters fit without truncation');
select throws_ok($$update public.profiles set bio = repeat(chr(129437), 151) where id = auth.uid()$$,
  '23514', null, 'A direct write cannot exceed 150 characters');
update public.profiles set bio = null where id = auth.uid();
select ok((select bio is null and is_discoverable from public.profiles where id = auth.uid()),
  'Clearing a bio leaves sharing unchanged');
update public.profiles set bio = 'Hiking' where id = auth.uid();
update public.profiles set major = 'Design' where id = auth.uid();

select pg_temp.login(2);
select is((select bio from public.profiles where id = pg_temp.uid(1)), 'Hiking',
  'A verified sharing peer can read a bio after an unrelated edit');
update public.profiles set bio = 'Changed by another student' where id = pg_temp.uid(1);
select is((select bio from public.profiles where id = pg_temp.uid(1)), 'Hiking',
  'Reading a peer bio does not allow editing it');
select lives_ok($$select public.set_student_block(pg_temp.uid(1), true, 0)$$, 'A peer can block the author');
select is_empty($$select bio from public.profiles where id = pg_temp.uid(1)$$,
  'A block hides the bio from the blocking student');

select pg_temp.login(3);
select is_empty($$select bio from public.profiles where id = pg_temp.uid(1)$$,
  'A sharing but unverified student cannot read the bio');
select pg_temp.login(4);
update public.profiles set bio = 'Book club' where id = auth.uid();
select ok((select bio = 'Book club' and not is_discoverable from public.profiles where id = auth.uid()),
  'A hidden student can edit their own bio without opting in to sharing');
select is_empty($$select bio from public.profiles where id = pg_temp.uid(1)$$,
  'A verified student who does not share cannot read peer bios');

select pg_temp.login(1);
select is_empty($$select bio from public.profiles where id = pg_temp.uid(4)$$,
  'The hidden student has no visible bio for a verified peer');
select throws_ok($$select public.get_admin_student_profile(pg_temp.uid(4))$$, '42501', null,
  'Students cannot read private bios through the admin route');
select pg_temp.login(5);
select is(public.get_admin_student_profile(pg_temp.uid(4)) #>> '{evidence,bio}', 'Book club',
  'The admin can review a bio on the detailed profile');
select ok(not exists (select from jsonb_array_elements(public.list_admin_student_profiles()) item where item ? 'bio'),
  'The admin directory listing omits bios');

select pg_temp.login(4);
select is(public.begin_my_account_deletion(pg_temp.uid(200), repeat('a', 64), 'DELETE')->>'accepted', 'true',
  'The hidden student can delete their account');
reset role;
select ok((select deleted_at is not null and bio is null and onboarding_completed_at is null
  from public.profiles where id = pg_temp.uid(4)), 'Deletion clears the bio on the retained profile');
select * from finish();
rollback;

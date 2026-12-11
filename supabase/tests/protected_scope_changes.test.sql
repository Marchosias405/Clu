begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();

create schema scope_test_private;
create schema scope_test_shared;
create schema scope_test_next_private;
create table scope_test_private.entries (id integer);
insert into scope_test_private.entries values (45);
create table scope_test_private.other (id integer);
select throws_ok($$alter table scope_test_private.entries set schema scope_test_shared$$,'42501',null,
  'A table needs scope-exit approval before moving out of its protected schema');
select lives_ok($$alter table scope_test_private.entries set schema scope_test_next_private$$,
  'Moving between protected schemas keeps the same protection');
select lives_ok($$alter table scope_test_next_private.entries rename to students$$,
  'A protected table can be renamed in place');
select is((select object_names from migration_guard_private.protected_relations
           where relation_id='scope_test_next_private.students'::regclass),
          array['scope_test_next_private','students'],'The registry follows the relation OID across both changes');
select throws_ok($$alter table scope_test_next_private.students set schema scope_test_shared$$,'42501',null,
  'A previous protected move and rename do not implicitly approve leaving');
select is((select count(*) from scope_test_next_private.students),1::bigint,'Refused migration preserves the row');

create schema scope_test_arriving;
create table scope_test_arriving.first_table (id integer);
create table scope_test_arriving.second_table (id integer);
alter schema scope_test_arriving rename to scope_test_arriving_private;
select migration_guard_private.authorize_change('leave scope',array['scope_test_arriving_private','first_table'],
  'Review the first test table');
select throws_ok($$alter schema scope_test_arriving_private rename to scope_test_departing$$,'42501',null,
  'Every protected relation in a schema needs its own approval');
select migration_guard_private.authorize_change('leave scope',array['scope_test_arriving_private','second_table'],
  'Review the second test table');
select lives_ok($$alter schema scope_test_arriving_private rename to scope_test_departing$$,
  'A schema can leave after both relation-specific approvals');
select is((select count(*) from migration_guard_private.protected_relations r
    where r.object_names[1]='scope_test_departing' and r.truncate_guard_attached),2::bigint,
  'An approved scope release keeps both physical truncate guards registered under their new names');

select migration_guard_private.authorize_change('leave scope',array['scope_test_next_private','students'],
  'Review a single test relation');
select lives_ok($$alter table scope_test_next_private.students set schema scope_test_shared$$,
  'A matching scope approval permits that single relation to move');
select throws_ok($$truncate scope_test_shared.students$$,'42501',
  'Clu database guard requires approval for truncate on {scope_test_shared,students}',
  'The attached truncate guard still requires approval under the new name');
select migration_guard_private.authorize_change('drop table',array['scope_test_private','other'],'Retire the fixture');
select lives_ok($$drop table scope_test_private.other$$,'Previously approved drops still work');
select is_empty($$select 1 from migration_guard_private.protected_relations r
    where r.object_names=array['scope_test_private','other']$$,
  'Approved drops remove a relation from the registry');

create extension if not exists postgres_fdw with schema extensions;
create server guard_scope_test_foreign foreign data wrapper postgres_fdw;
create foreign table scope_test_private.foreign_student (id integer) server guard_scope_test_foreign;
select lives_ok($$select migration_guard_private.verify_scope_enrollment()$$,
  'The installation check covers the registered tables and foreign tables');
delete from migration_guard_private.protected_relations where relation_id='scope_test_private.foreign_student'::regclass;
select throws_ok($$select migration_guard_private.verify_scope_enrollment()$$,'55000',null,
  'Installation verification detects a missing foreign-table registration');
select migration_guard_private.check_relation_scope('scope_test_private.foreign_student'::regclass);
select lives_ok($$select migration_guard_private.verify_scope_enrollment()$$,
  'Re-enrolling the expected table restores complete coverage');
select throws_ok($$alter foreign table scope_test_private.foreign_student set schema scope_test_shared$$,
  '42501',null,'Scope exit applies to a foreign table covered by protected drop checks');

-- The Supabase Stripe wrapper imports from its built-in schema definitions.
-- A synthetic key and a loopback URL keep the fixture independent of Stripe.
create extension if not exists wrappers with schema extensions;
create foreign data wrapper guard_scope_fixture_wrapper
  handler extensions.stripe_fdw_handler validator extensions.stripe_fdw_validator;
create server guard_scope_fixture_import foreign data wrapper guard_scope_fixture_wrapper
  options (api_key 'fixture', api_url 'http://127.0.0.1:1');
import foreign schema stripe limit to (customers) from server guard_scope_fixture_import into scope_test_private;
select is((select object_names from migration_guard_private.protected_relations
           where relation_id='scope_test_private.customers'::regclass),array['scope_test_private','customers'],
  'Importing foreign tables registers each protected relation');
select throws_ok($$alter foreign table scope_test_private.customers set schema scope_test_shared$$,'42501',
  'Clu database guard requires approval for leave scope on {scope_test_private,customers}',
  'An imported foreign table requires the same scope-exit approval');
select migration_guard_private.authorize_change('leave scope',array['scope_test_private','customers'],
  'Review the imported fixture table');
select lives_ok($$alter foreign table scope_test_private.customers set schema scope_test_shared$$,
  'A reviewed imported foreign table can move');

select * from finish();
rollback;

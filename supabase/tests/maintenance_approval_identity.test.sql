begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(10);

create schema guard_identity_private;
create table guard_identity_private.example (id integer, note text);
select throws_ok($$select migration_guard_private.authorize_change('drop column',
  array['guard_identity_private','example','missing'],'Fixture approval')$$, '22023', null,
  'A missing object cannot receive advance approval');

select migration_guard_private.authorize_change('drop column',array['guard_identity_private','example','note'],'Retire the original column');
alter table guard_identity_private.example drop column note;
alter table guard_identity_private.example add column note text;
select throws_ok($$alter table guard_identity_private.example drop column note$$, '42501', null,
  'A replacement column with the same table and name has a different attribute number');

select migration_guard_private.authorize_change('truncate',array['guard_identity_private','example'],'Fixture approval');
select migration_guard_private.authorize_change('rewrite type',array['guard_identity_private','example'],'Fixture approval');
select migration_guard_private.authorize_change('drop table',array['guard_identity_private','example'],'Retire original fixture');
select lives_ok($$drop table guard_identity_private.example$$, 'The original table matches its approval');
create table guard_identity_private.example (id integer);
select throws_ok($$drop table guard_identity_private.example$$, '42501', null,
  'A new table at the approved name requires its own drop approval');
select throws_ok($$truncate guard_identity_private.example$$, '42501', null,
  'The replacement table requires its own truncate approval');
select throws_ok($$alter table guard_identity_private.example alter column id type text using id::text$$,
  '42501', null, 'The replacement table requires its own physical rewrite approval');

select migration_guard_private.authorize_change('drop table',array['guard_identity_private','example'],'Retire replacement fixture');
select lives_ok($$drop table guard_identity_private.example$$, 'Explicitly reviewing the replacement authorizes its removal');
select migration_guard_private.authorize_change('drop schema',array['guard_identity_private'],'Retire original namespace');
select lives_ok($$drop schema guard_identity_private$$, 'The original namespace matches its approval');
create schema guard_identity_private;
select throws_ok($$drop schema guard_identity_private$$, '42501', null,
  'A new namespace at the approved name requires its own approval');
select migration_guard_private.authorize_change('drop schema',array['guard_identity_private'],'Retire replacement namespace');
select lives_ok($$drop schema guard_identity_private$$, 'Explicitly reviewing the replacement namespace authorizes its removal');

select * from finish();
rollback;

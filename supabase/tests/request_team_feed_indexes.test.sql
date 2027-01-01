begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(2);

-- Check the index definitions instead of relying on plan choices for tiny fixtures.
select ok(exists (
  select 1 from pg_index i
  where i.indrelid = 'public.requests'::regclass
    and i.indexrelid = to_regclass('public.' || expected.name)
    and i.indisvalid and i.indisready
    and strpos(pg_get_indexdef(i.indexrelid), 'USING btree (' || expected.keys || ')') > 0
    and pg_get_expr(i.indpred, i.indrelid) =
      $$((status = 'open'::text) OR ((status = 'accepted'::text) AND (team_revision IS NOT NULL)))$$
), expected.name || ' orders open requests and accepted teams for pagination')
from (values
  ('requests_team_feed_idx', 'is_urgent DESC, created_at DESC, id DESC'),
  ('requests_team_category_feed_idx', 'category, is_urgent DESC, created_at DESC, id DESC')
) as expected(name, keys);

select * from finish();
rollback;

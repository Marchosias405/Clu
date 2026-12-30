-- Match get_request_feed's stable eligibility and sort order. Expiry and
-- per-student visibility still have to be checked at read time.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create index requests_team_feed_idx
  on public.requests (is_urgent desc, created_at desc, id desc)
  where status = 'open' or (status = 'accepted' and team_revision is not null);

create index requests_team_category_feed_idx
  on public.requests (category, is_urgent desc, created_at desc, id desc)
  where status = 'open' or (status = 'accepted' and team_revision is not null);

commit;

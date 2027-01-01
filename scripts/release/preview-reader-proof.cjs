/* global __dirname */
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const { project, previewCliTarget, badgeFile, noticeFile } = require('./preview.cjs');

const teamGateVersion = '20261231031342';

function migration(file) {
  return fs.readFileSync(path.join(__dirname, '../../supabase/migrations', file), 'utf8')
    .replaceAll('\r\n', '\n');
}

// Reproduce the exact insertion made by the migration, without executing SQL.
function withTeamGate(body) {
  const marker = '  perform safety_private.check_account_access();';
  const parts = migration(teamGateVersion + '_team_deletion_order.sql').split('$guard$');
  assert.equal(parts.length, 3, 'Expected one team deletion gate');
  assert.equal(body.split(marker).length, 2, 'Expected one team access check');
  return body.replace(marker, () => parts[1] + marker);
}

// Compare the installed bodies, including their guards, against the reviewed
// checkout. Never accept the original unfiltered readers or the null bridge.
function bodyDigest(file, name, transform = body => body) {
  const sql = migration(file);
  const matches = [...sql.matchAll(/^create (?:or replace )?function ([\w.]+)\s*\([^$]+?\bas\s+(\$(?:function)?\$)([\s\S]*?)\2;/gim)]
    .filter(match => match[1] === name);
  assert.equal(matches.length, 1, 'Expected one reviewed definition for ' + name);
  return createHash('sha256').update(transform(matches[0][3])).digest('hex');
}

function recoveryQuery({ interruptedWeb = false, linkedRecovery = false } = {}) {
  // A stale PostgREST schema cache can also return PGRST202. Only staging a
  // replacement export requires absence in both the API and the catalog.
  const missing = interruptedWeb ? `and not exists (
    select from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('get_request_contact_v3', 'get_request_offer_page_v6')
  )` : '';
  const teams = '20261227021000_request_teams.sql';
  // The v3/v6 readers can already be live while the team lock is pending.
  // Only linked recovery consults migration history. Select one exact digest
  // in the same snapshot as pg_proc so a recorded upgrade cannot fall back.
  const guarded = bodyDigest(teams, 'request_private.change_team', withTeamGate);
  const teamDigest = linkedRecovery ? `case when exists (select from supabase_migrations.schema_migrations
      where version = '${teamGateVersion}') then '${guarded}' else '${bodyDigest(teams, 'request_private.change_team')}' end`
    : `'${guarded}'`;
  // 20261112043542_moderation_enforcement prepended this to both original RPCs.
  const guard = body => 'select safety_private.check_account_access(); ' + body;
  const contact = 'p_request_id uuid, p_other_profile_id uuid';
  const offers = 'p_request_id uuid, p_limit integer, p_offset integer';
  const change = 'p_request_id uuid, p_action text, p_expected_round integer, p_expected_points integer, p_expected_revision integer, p_offer_id uuid, p_replace_id uuid';
  const submit = 'p_action text, p_target_id uuid, p_expected_round integer, p_expected_points integer, p_message text';
  const page = 'TABLE(id uuid, request_id uuid, offering_user_id uuid, status text, message text, created_at timestamp with time zone, ' +
    'request_title text, request_status text, request_deadline_at timestamp with time zone, helper_display_name text, ' +
    'helper_major text, helper_year smallint, helper_campus text, offer_round integer, request_offer_round integer, ' +
    'request_points integer, has_assignment_history boolean';
  const routines = [
    ['public.get_request_contact', contact, '20260927075447_request_contacts_and_unread_total.sql', guard],
    ['public.get_request_offer_page_v4', offers, '20260926085648_cancelled_assignment_ratings.sql', guard],
    ['messaging_private.request_contact', contact, teams],
    ['request_private.offer_page_v4', offers, teams],
    ['public.change_request_team', change, teams],
    ['public.get_request_contact_v2', contact, badgeFile],
    ['public.get_request_offer_page_v5', offers, badgeFile],
    ['messaging_private.request_contact_v2', contact, noticeFile],
    ['request_private.offer_page_v5', offers, noticeFile],
    ['public.submit_my_request_offer_with_notice', submit, noticeFile],
    ['request_private.submit_offer_with_notice', submit, noticeFile],
  ].map(([name, args, file, transform]) =>
    `('${name}', '${args}', '${bodyDigest(file, name, transform)}')`).join(',\n    ');

  // One catalog snapshot, no RPC execution or student data. LEFT JOIN keeps
  // missing functions visible. IS TRUE rejects missing settings as well.
  return `with required(routine, arguments, digest) as (
  values
    ${routines},
    ('request_private.change_team', '${change}', ${teamDigest}),
    ('request_private.finish_team', format('r %s, pay boolean', 'public.requests'::regclass),
      '${bodyDigest(teams, 'request_private.finish_team')}')
), functions as (
  select bool_and((
    p.prokind = 'f' and pg_get_function_identity_arguments(p.oid) = r.arguments
    and pg_get_function_result(p.oid) = case
      when p.proname = 'finish_team' then 'void'
      when p.proname like '%contact%' then 'jsonb'
      when p.proname like '%page_v4' then '${page})'
      when p.proname like '%page_v5' then '${page}, helper_is_sfu_verified boolean)'
      else 'uuid' end
    and p.prosecdef = (n.nspname <> 'public' and p.proname <> 'finish_team')
    and p.proconfig = array['search_path=""']
    and not p.proisstrict
    and encode(sha256(convert_to(replace(p.prosrc, chr(13)||chr(10), chr(10)), 'UTF8')), 'hex') = r.digest
    and has_schema_privilege('authenticated', n.oid, 'usage')
    and has_function_privilege('authenticated', p.oid, 'execute') = (p.proname <> 'finish_team')
    and not has_function_privilege('authenticated', p.oid, 'execute with grant option')
    and not has_function_privilege('anon', p.oid, 'execute')
    and not has_function_privilege('service_role', p.oid, 'execute')
  ) is true) as valid
  from required r
  left join pg_namespace n on n.nspname = split_part(r.routine, '.', 1)
  left join pg_proc p on p.pronamespace = n.oid and p.proname = split_part(r.routine, '.', 2)
), notices as (
  select t.oid as notices, v.oid as badges
  from pg_class t, pg_class v
  where t.oid = to_regclass('request_private.offer_badge_notices')
    and t.relkind = 'r' and t.relrowsecurity
    and exists (select from pg_policy policy where policy.polrelid = t.oid
      and policy.polname = 'no_client_badge_notices' and not policy.polpermissive and policy.polcmd = '*'
      and policy.polroles @> array['authenticated'::regrole::oid, 'anon'::regrole::oid]
      and pg_get_expr(policy.polqual, t.oid) = 'false' and pg_get_expr(policy.polwithcheck, t.oid) = 'false')
    and v.oid = to_regclass('request_private.noticed_offer_badges')
    and v.relkind = 'v' and v.reloptions @> array['security_invoker=true']
    and regexp_replace(trim(pg_get_viewdef(v.oid, true)), '[[:space:]]+', ' ', 'g') =
      format('SELECT o.request_id, o.offering_user_id, n.action_id, n.offer_round, p.is_sfu_verified FROM %s o ' ||
        'JOIN %s n ON n.offer_id = o.id AND n.action_id = COALESCE(o.reoffer_id, o.id) AND n.offer_round = o.offer_round ' ||
        'JOIN %s p ON p.id = o.offering_user_id AND p.deleted_at IS NULL;',
        'public.request_offers'::regclass, t.oid::regclass, 'public.profiles'::regclass)
)
select (
  (select valid from functions)
  ${missing}
  and has_schema_privilege('authenticated', 'safety_private', 'usage')
  and has_function_privilege('authenticated', 'safety_private.check_account_access()', 'execute')
  and has_column_privilege('authenticated', 'public.requests', 'team_revision', 'select')
  and has_column_privilege('authenticated', 'public.requests', 'selected_helper_count', 'select')
  and exists (
    select from notices n where not exists (
      select from unnest(array[n.notices, n.badges]) obj
      cross join unnest(array['authenticated', 'anon', 'service_role']) client
      where has_table_privilege(client, obj, 'select, insert, update, delete, truncate, references, trigger')
        or has_any_column_privilege(client, obj, 'select, insert, update, references')
    )
  )
) is true as ready`;
}

async function runCli(args, target) {
  const cli = require.resolve('supabase/dist/supabase.js');
  const { stdout } = await promisify(execFile)(process.execPath, [cli, ...args],
    { env: { ...process.env, ...target }, timeout: 30000, windowsHide: true, maxBuffer: 1024 * 1024 });
  return stdout;
}

async function readPreviewRows(directory, sql, cli = runCli) {
  assert.ok(typeof directory === 'string' && directory.trim(), 'Supply the linked Preview workdir');
  assert.ok(!process.env.SUPABASE_CLI_BINARY_OVERRIDE, 'Use the pinned Supabase CLI binary');
  const workdir = path.resolve(directory);
  const linked = fs.readFileSync(path.join(workdir, 'supabase/.temp/project-ref'), 'utf8').trim();
  assert.ok(linked === project, 'Expected a workdir linked to Clu Preview');
  // Neither CLI errors nor malformed JSON are safe to print verbatim.
  async function read(args) {
    try { return await cli(args, previewCliTarget); } catch { throw new Error('Supabase CLI failed to verify Preview'); }
  }
  assert.ok((await read(['--version'])).trim() === '2.109.1', 'Unexpected Supabase CLI version');
  // Force the rows envelope. Auto detection returns a bare array in a human shell.
  const output = await read(['db', 'query', '--linked', '--workdir', workdir, '--output', 'json', '--agent', 'yes', sql]);
  let result;
  try { result = JSON.parse(output); } catch { throw new Error('Invalid Supabase CLI response'); }
  assert.ok(!result?.error && Array.isArray(result?.rows), 'Invalid Supabase CLI response');
  return result.rows;
}

async function assertRecoveryBackend(directory, { interruptedWeb = false, cli = runCli } = {}) {
  const rows = await readPreviewRows(directory, recoveryQuery({ interruptedWeb, linkedRecovery: true }), cli);
  assert.ok(rows.length === 1 && rows[0]?.ready === true,
    'Could not verify Preview team access and notice-aware request readers');
}

module.exports = { assertRecoveryBackend, recoveryQuery, readPreviewRows };

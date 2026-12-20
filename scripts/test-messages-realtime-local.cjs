// Local Auth, RPC and Postgres Changes integration on disposable accounts.
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { createClient } = require('@supabase/supabase-js');
const { localClientConfig, localSql: sql, createStudentFixture, cleanupStudentFixtures } = require('./local-student-fixtures.cjs');
const { url, key } = localClientConfig();
const users = [], transports = [];
const productionStops = [];
const { subscribe, subscribeProduction, assertPayload, probeIneligible, checkReconnected, checkEnrollment } =
  require('./local-activity-fixtures.cjs')('messages', transports, productionStops);
let checks = 0;
const pass = label => { checks += 1; console.log('PASS ' + label); };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function fingerprint() {
  return sql("select tablename from pg_tables where schemaname='public' order by tablename")
    .split(/\r?\n/).filter(Boolean).map(table => {
      assert.match(table, /^[a-z_]+$/);
      return table + ':' + sql(`select count(*)::text || ':' || md5(coalesce(string_agg(row_to_json(t)::text, chr(10) order by row_to_json(t)::text), '')) from public.${table} t`);
    }).join('\n');
}
async function account(completed = true) {
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const credentials = createStudentFixture();
  const { email, password } = credentials;
  const signup = await client.auth.signUp({ email, password });
  if (signup.error) throw signup.error;
  const id = signup.data.user.id;
  assert.match(id, /^[0-9a-f-]{36}$/);
  const user = { id, client, credentials };
  users.push(user);
  sql(`update auth.users set email_confirmed_at=now() where id='${id}';
    ${completed ? `update public.profiles set display_name='Realtime Tester',major='Testing',year_of_study=2,is_discoverable=true,onboarding_completed_at=now(),campus_id=(select id from public.campuses where slug='burnaby') where id='${id}';` : ''}`);
  const signin = signup.data.session ? signup : await client.auth.signInWithPassword({ email, password });
  if (signin.error) throw signin.error;
  user.token = signin.data.session.access_token;
  return user;
}
async function rpc(user, name, args) {
  const { data, error } = await user.client.rpc(name, args);
  if (error) throw error;
  return data;
}
async function waitFor(test, label) {
  const until = Date.now() + 8000;
  while (Date.now() < until) {
    if (test()) return;
    await pause(40);
  }
  throw Error('Timed out: ' + label);
}
(async () => {
  const before = fingerprint();
  try {
    const a = await account(), b = await account(), outsider = await account();
    const incomplete = await account(false), deleted = await account(), banned = await account();
    const aLive = await subscribe(a), bLive = await subscribe(b);
    const production = await subscribeProduction(a);
    assert.equal(aLive.status, 'SUBSCRIBED'); assert.equal(bLive.status, 'SUBSCRIBED');
    pass('completed accounts subscribe to their own activity');
    const unauthorized = await subscribe(outsider, a);
    assert.equal(unauthorized.status, 'SUBSCRIBED', 'a joined socket alone confers no row access');
    const anonymous = await subscribe(null, a);
    sql(`update auth.users set deleted_at=now() where id='${deleted.id}';
      update auth.users set banned_until=now()+interval '1 day' where id='${banned.id}';`);
    const blocked = await probeIneligible([incomplete, deleted, banned]);
    const id = await rpc(a, 'start_direct_conversation', { p_other_profile_id: b.id });
    try {
      await waitFor(() => aLive.events.length > 0 && bLive.events.length > 0, 'new conversation notifications');
    } catch (error) {
      const written = sql(`select count(*) from public.activity_signals
        where stream='messages' and recipient_id in ('${a.id}','${b.id}')`);
      throw Error(`${error.message} (rows ${written}, sender ${aLive.events.length}, peer ${bLive.events.length}, app ${production.events.length})`);
    }
    assert.equal(aLive.events.length, 1);
    assert.equal(bLive.events.length, 1);
    assertPayload(aLive.events, a, 'INSERT'); assertPayload(bLive.events, b, 'INSERT');
    await waitFor(() => production.events.length === 1, 'production transport callback');
    assert.deepEqual(production.events, [null]);
    pass('production transport requests a reload without a conversation ID');
    pass('new direct conversation membership notifies both participants after commit');
    aLive.events.length = 0; bLive.events.length = 0;
    const clientId = crypto.randomUUID();
    const first = await rpc(a, 'send_conversation_message', { p_conversation_id: id, p_client_message_id: clientId, p_body: 'Private content stays in authorized history' });
    await waitFor(() => aLive.events.length === 1 && bLive.events.length === 1, 'message invalidations');
    assertPayload(aLive.events, a, 'UPDATE'); assertPayload(bLive.events, b, 'UPDATE');
    pass('a persisted direct message notifies both participants with no body or read state');
    assert.equal(await rpc(b, 'get_my_unread_message_count'), 1);
    assert.equal((await rpc(b, 'get_conversation_messages', { p_conversation_id: id }))[0].id, first.id);
    pass('event recipients refetch the persisted message and unread total through authorized RPCs');
    await rpc(a, 'send_conversation_message', { p_conversation_id: id, p_client_message_id: clientId, p_body: first.body });
    await pause(250);
    assert.equal(aLive.events.length, 1); assert.equal(bLive.events.length, 1);
    pass('idempotent message retries emit no duplicate insertion event');
    aLive.events.length = 0; bLive.events.length = 0;
    await rpc(b, 'mark_conversation_read', { p_conversation_id: id, p_through_sequence: first.sequence });
    await waitFor(() => bLive.events.length === 1 && aLive.events.length === 1, 'read cursor and peer receipt invalidation');
    await pause(250);
    assertPayload(aLive.events, a, 'UPDATE'); assertPayload(bLive.events, b, 'UPDATE');
    const receipts = await rpc(a, 'get_message_read_receipts', { p_conversation_id: id, p_message_ids: [first.id] });
    assert.equal(receipts[0].is_read, true); assert.ok(Number.isFinite(Date.parse(receipts[0].read_at)));
    pass('reader and sender receive private invalidations; sender refetches the persisted read time');
    await rpc(b, 'mark_conversation_read', { p_conversation_id: id, p_through_sequence: first.sequence });
    await pause(250); assert.equal(bLive.events.length, 1);
    assert.equal(aLive.events.length, 1);
    pass('unchanged read cursors emit no events and cannot create refetch loops');
    await waitFor(() => production.events.length === 3, 'production updates for the message and its receipt');
    assert.deepEqual(production.events, [null, null, null]);
    await unauthorized.channel.send({ type: 'broadcast', event: 'messages_changed', payload: { conversation_id: id, forged: true } });
    await pause(250); assert.equal(aLive.events.length, 1);
    assert.equal(production.events.length, 3);
    pass('the production transport ignores broadcasts on the same channel');
    await bLive.transport.removeAllChannels();
    await bLive.transport.disconnect();
    await rpc(a, 'send_conversation_message', { p_conversation_id: id, p_client_message_id: crypto.randomUUID(), p_body: 'Persisted while receiver disconnected' });
    const resumed = await subscribe(b);
    assert.equal(resumed.status, 'SUBSCRIBED');
    assert.equal((await rpc(b, 'get_conversation_messages', { p_conversation_id: id })).length, 2);
    assert.equal(await rpc(b, 'get_my_unread_message_count'), 1);
    pass('reconnection refetch recovers messages missed while the socket was disconnected');
    await rpc(a, 'send_conversation_message', { p_conversation_id: id, p_client_message_id: crypto.randomUUID(), p_body: 'Live after reconnect' });
    await checkReconnected(b, resumed, waitFor);
    pass('private invalidations resume after reconnect');
    await checkEnrollment(a, aLive, b, resumed, waitFor);
    pass('a joined socket loses activity on enrollment and resumes when another device removes the factor');
    for (const socket of [unauthorized, anonymous, ...blocked]) assert.equal(socket.received.length, 0);
    pass('outsider, anonymous, incomplete, banned and deleted sessions receive no private updates');
    sql(`update auth.users set banned_until=now()+interval '1 day' where id='${b.id}';`);
    resumed.events.length = 0;
    await assert.rejects(rpc(a, 'send_conversation_message', { p_conversation_id: id, p_client_message_id: crypto.randomUUID(),
      p_body: 'No event for newly ineligible receiver' }), error => error.code === '42501');
    sql(`update public.activity_signals set revision=gen_random_uuid() where recipient_id='${b.id}' and stream='messages'`);
    await pause(500); assert.equal(resumed.events.length, 0);
    pass('a newly ineligible account loses delivery on an already-connected socket');
  } finally {
    for (const stop of productionStops) stop();
    for (const transport of transports) { await transport.removeAllChannels(); await transport.disconnect(); }
    for (const user of users) await user.client.auth.signOut();
    cleanupStudentFixtures(users.map(user => user.credentials));
    assert.equal(fingerprint(), before);
    pass('all temporary fixtures cleaned; existing public data fingerprint unchanged');
  }
  console.log(`${checks} local Realtime checks passed.`);
})().catch(error => { console.error(error); process.exitCode = 1; });

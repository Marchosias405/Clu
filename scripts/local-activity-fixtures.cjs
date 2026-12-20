/* global __dirname */
// Subscribe without the app's filters so a delivery to an unauthorized client
// fails the integration test even if its UI would have ignored the payload.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const ts = require('typescript');
const { RealtimeClient } = require('@supabase/supabase-js');
const { localClientConfig, localSql: sql } = require('./local-student-fixtures.cjs');
const { url, key } = localClientConfig();

module.exports = function localActivity(stream, transports, productionStops) {
  assert.ok(['messages', 'notifications'].includes(stream));
  const api = stream === 'messages' ? 'connectAccountMessages' : 'connectAccountNotifications';
  const source = path.join(__dirname, '../src/lib/' + stream + 'RealtimeTransport.ts');
  const code = ts.transpileModule(fs.readFileSync(source, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require(name) {
    if (name === './activitySignals') return require('./activity-signals-fixture.cjs')(RealtimeClient, {
      supabaseUrl: url, supabasePublishableKey: key,
    });
    throw Error('Unexpected transport import: ' + name);
  } }, { filename: source });

  async function subscribe(user, recipient = user) {
    const transport = new RealtimeClient(url.replace('http:', 'ws:') + '/realtime/v1', {
      params: { apikey: key }, accessToken: async () => user?.token ?? null, timeout: 5000,
    });
    transports.push(transport);
    if (user) await transport.setAuth(user.token);
    const channel = transport.channel('clu:activity:' + stream, { config: { broadcast: { self: true } } });
    const received = [], events = [], broadcasts = [];
    // Keep broadcast probes separate from the database events they must never generate.
    channel.on('broadcast', { event: stream + '_changed' }, packet => broadcasts.push(packet.payload));
    for (const event of ['INSERT', 'UPDATE']) {
      channel.on('postgres_changes', {
        event, schema: 'public', table: 'activity_signals', filter: 'recipient_id=eq.' + recipient.id,
      }, payload => {
        received.push(payload);
        if (payload.new?.stream === stream) events.push(payload);
      });
    }
    const status = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Activity subscription did not settle')), 8000);
      channel.subscribe(state => {
        if (['SUBSCRIBED', 'CHANNEL_ERROR', 'TIMED_OUT'].includes(state)) {
          clearTimeout(timer);
          resolve(state);
        }
      });
    });
    return { transport, channel, received, events, broadcasts, status };
  }

  async function subscribeProduction(user) {
    const events = [];
    let stop;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Production transport did not subscribe')), 8000);
      stop = exports[api](user.id, user.token)({
        changed: value => events.push(value),
        ready: () => { clearTimeout(timer); resolve(); },
        unavailable: () => { /* Its caller handles retry and reconnect. */ },
      });
      productionStops.push(stop);
    });
    return { events, stop };
  }

  function assertPayload(events, recipient, change) {
    assert.ok(events.length > 0);
    for (const payload of events) {
      assert.equal(payload.eventType, change);
      assert.deepEqual(Object.keys(payload.new).sort(), ['id', 'recipient_id', 'revision', 'stream']);
      assert.equal(payload.new.recipient_id, recipient.id);
      assert.equal(payload.new.stream, stream);
      assert.match(payload.new.id, /^[0-9a-f-]{36}$/);
      assert.match(payload.new.revision, /^[0-9a-f-]{36}$/);
      assert.ok(Object.keys(payload.old ?? {}).every(key => key === 'id'));
    }
  }
  // Use disposable account IDs issued by the local fixture. Insert as a trusted
  // writer to exercise dispatch RLS independently of the eligible-writer check.
  async function probeIneligible(users) {
    const probes = [];
    for (const user of users) {
      assert.match(user.id, /^[0-9a-f-]{36}$/);
      probes.push(await subscribe(user));
      sql(`insert into public.activity_signals(recipient_id,stream)
        values ('${user.id}','${stream}') on conflict (recipient_id, stream) do update set revision=excluded.revision`);
    }
    return probes;
  }

  async function checkReconnected(recipient, live, waitFor) {
    // A disconnected write can still be in the replication queue when the
    // subscriber rejoins. Match the new commit instead of counting callbacks.
    assert.match(recipient.id, /^[0-9a-f-]{36}$/);
    const revision = sql(`select revision from public.activity_signals
      where recipient_id='${recipient.id}' and stream='${stream}'`);
    assert.match(revision, /^[0-9a-f-]{36}$/);
    await waitFor(() => live.events.some(event => event.new.revision === revision),
      `latest ${stream} revision after reconnect`);
    assertPayload(live.events, recipient, 'UPDATE');
  }

  async function checkEnrollment(control, controlLive, recipient, live, waitFor) {
    // Queue a signal first, then verify a factor in the same commit. When
    // Realtime reads the change, the already-open AAL1 socket must be denied.
    const factor = randomUUID(), hidden = randomUUID(), visible = randomUUID(), resumed = randomUUID();
    const signal = (user, revision) => {
      assert.match(user.id, /^[0-9a-f-]{36}$/);
      return `insert into public.activity_signals(recipient_id,stream,revision)
        values ('${user.id}','${stream}','${revision}')
        on conflict (recipient_id,stream) do update set revision=excluded.revision;`;
    };
    const received = (socket, revision) => socket.received.some(p => p.new?.revision === revision);
    sql(`begin;
      ${signal(recipient, hidden)}
      insert into auth.mfa_factors(id,user_id,friendly_name,factor_type,status,created_at,updated_at)
        values ('${factor}','${recipient.id}','Local subscription test','totp','verified',now(),now());
      ${signal(control, visible)}
      commit;`);
    await waitFor(() => received(controlLive, visible), 'eligible socket received the control signal');
    assert.ok(!received(live, hidden));
    // Simulate a second device removing that factor. Keep both the token and
    // the socket untouched. The next update must arrive without a reconnect.
    sql(`begin;
      delete from auth.mfa_factors where id='${factor}' and user_id='${recipient.id}';
      ${signal(recipient, resumed)}
      commit;`);
    await waitFor(() => received(live, resumed), 'original socket resumed after final factor removal');
    assert.ok(!received(live, hidden));
  }
  return { subscribe, subscribeProduction, assertPayload, probeIneligible, checkReconnected, checkEnrollment };
};

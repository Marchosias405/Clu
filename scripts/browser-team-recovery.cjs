const assert = require('node:assert/strict');
const { createClient } = require('@supabase/supabase-js');
const { devices } = require('playwright-core');
const { localClientConfig } = require('./local-student-fixtures.cjs');

const button = (page, name) => page.getByRole('button', { name, exact: true });

async function result(query) {
  const { data, error } = await query;
  assert.ifError(error);
  return data;
}

// Set up real assignments with ordinary student sessions, independent of the
// browser that must recover them. Only the two new badge readers are missing.
async function participant(browser, origin, { account, name }, device) {
  const backend = localClientConfig();
  const db = createClient(backend.url, backend.key, { auth: { persistSession: false, autoRefreshToken: false } });
  assert.ifError((await db.auth.signInWithPassword(account)).error);
  const page = await browser.newPage({ ...device, serviceWorkers: 'block' });
  page.setDefaultTimeout(20000);
  const calls = new Set();
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (url.origin !== backend.url) return route.abort();
    if (request.method() === 'POST' && url.pathname.startsWith('/rest/v1/rpc/')) {
      const rpc = url.pathname.split('/').pop();
      calls.add(rpc);
      if (rpc === 'get_request_offer_page_v6' || rpc === 'get_request_contact_v3') {
        return route.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': origin },
          json: { code: 'PGRST202', message: 'Could not find the function public.' + rpc + '() in the schema cache' } });
      }
    }
    return route.continue();
  });
  await page.goto(origin + '/sign-in');
  await page.getByRole('textbox', { name: 'Email address', exact: true }).fill(account.email);
  await page.getByPlaceholder('Enter your password').fill(account.password);
  await page.getByText('Sign In', { exact: true }).click();
  await page.getByText('Hi, ' + name, { exact: true }).waitFor();
  return { page, db, name, calls };
}

async function exercise(origin, poster, helper, action) {
  const rpc = (student, method, args) => result(student.db.rpc(method, args));
  const wallet = student => rpc(student, 'get_my_points');
  const [before, other] = await Promise.all([wallet(poster), wallet(helper)]);
  const id = await rpc(poster, 'save_my_request', { p_request_id: null, p_payload: {
    category: 'other', title: 'Team recovery ' + action, description: 'Bring study guides to the library.',
    room_location: 'Library', deadline_at: new Date(Date.now() + 86400000).toISOString(), people_needed: 1, points: 5,
  } });
  const terms = { p_expected_points: 5, p_expected_round: 1 };
  const offer = await rpc(helper, 'submit_my_request_offer_with_notice', { ...terms, p_action: 'create', p_target_id: id });
  await rpc(poster, 'change_request_team', { ...terms, p_request_id: id, p_action: 'add', p_offer_id: offer, p_expected_revision: 0 });
  const hold = () => result(poster.db.from('request_point_reservations').select('status,amount').eq('request_id', id).single());
  assert.deepEqual(await hold(), { status: 'reserved', amount: 5 });
  assert.equal((await wallet(poster)).reserved, before.reserved + 5);

  const url = origin + '/requests/' + id;
  await Promise.all([poster.page.goto(url), helper.page.goto(url)]);
  await button(poster.page, 'Confirm completion').waitFor();
  await button(helper.page, 'Leave request').waitFor();
  await helper.page.getByText(poster.name, { exact: true }).waitFor();
  for (const { page } of [poster, helper]) {
    assert.equal(await page.getByLabel(/^SFU email (not )?verified$/).count(), 0);
  }

  const actor = action === 'leave' ? helper.page : poster.page;
  if (action === 'cancel') await actor.getByRole('button', { name: /^Details/ }).click();
  const [start, confirm] = {
    complete: ['Confirm completion', 'Confirm and transfer'],
    cancel: ['Cancel Request', 'Cancel request'],
    leave: ['Leave request', 'Leave request'],
  }[action];
  await button(actor, start).click();
  const [response] = await Promise.all([
    actor.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/rest/v1/rpc/change_request_team')),
    button(actor.getByRole('dialog'), confirm).click(),
  ]);
  assert.deepEqual(response.request().postDataJSON(), { ...terms, p_request_id: id, p_expected_revision: 1,
    p_action: action, p_offer_id: action === 'leave' ? offer : null, p_replace_id: null });
  assert.equal(await response.json(), id);
  const request = await result(poster.db.from('requests').select('status,team_revision').eq('id', id).single());
  assert.deepEqual(request, {
    status: { complete: 'completed', cancel: 'cancelled', leave: 'open' }[action],
    team_revision: action === 'leave' ? null : 2,
  });
  const paid = action === 'complete' ? 5 : 0;
  assert.deepEqual(await hold(), { status: paid ? 'settled' : 'released', amount: 5 });
  const [after, earned] = await Promise.all([wallet(poster), wallet(helper)]);
  assert.deepEqual([after.balance, after.reserved], [before.balance - paid, before.reserved]);
  assert.deepEqual([earned.balance, earned.reserved], [other.balance + paid, other.reserved]);
}

async function checkTeamRecovery(browser, origin, students) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const [desktop, android] = await Promise.all([
    participant(browser, origin, students[0], devices['Desktop Chrome']),
    participant(browser, origin, students[1], devices['Pixel 7']),
  ]);
  for (const action of ['complete', 'cancel', 'leave']) {
    await exercise(origin, desktop, android, action);
    await exercise(origin, android, desktop, action);
  }
  for (const { calls } of [desktop, android]) {
    for (const rpc of ['get_request_offer_page_v6', 'get_request_offer_page_v4', 'get_request_contact_v3', 'get_request_contact']) {
      assert.ok(calls.has(rpc), 'Expected the badge-free fallback for ' + rpc);
    }
    assert.ok(!calls.has('get_request_offer_page_v5') && !calls.has('get_request_contact_v2'));
  }
  console.log('PASS fresh desktop and Android browser sign-in, team completion, cancellation and departure without badge RPCs');
}

module.exports = { checkTeamRecovery };

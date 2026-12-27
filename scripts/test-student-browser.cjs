// Run against an Expo web export and the local Supabase stack. Each browser
// context has its own storage, just as two students' devices would.
const assert = require('node:assert/strict');
const { openRoute, reloadSignedIn, logOutFromProfile } = require('./browser-auth-navigation.cjs');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { createClient } = require('@supabase/supabase-js');
const serveStatic = require('serve-static');
const { localClientConfig, createStudentFixture, cleanupStudentFixtures } = require('./local-student-fixtures.cjs');

// Separate tab, same stored login. Shift only the tab's wall clock, leaving
// real elapsed time and the local Auth server unchanged.
async function checkProfileReturn(context, origin) {
  const page = await context.newPage();
  try {
    await page.addInitScript(() => {
      const wall = Date.now;
      Date.now = () => wall() + 26 * 60 * 60 * 1000;
    });
    const refreshes = [];
    page.on('request', request => {
      if (request.url().includes('grant_type=refresh_token')) refreshes.push(request.method());
    });
    await page.goto(origin);
    await page.getByRole('tab', { name: 'Profile', exact: true }).click();
    const open = page.getByRole('button', { name: 'Delete account', exact: true });
    const keep = page.getByRole('button', { name: 'Keep my account', exact: true });
    for (const via of ['keep', 'back']) {
      await open.press('Enter');
      // React Native Web activates the dialog’s Back handler after the slide animation.
      await page.getByRole('dialog').filter({ has: keep }).waitFor({ state: 'visible' });
      if (via === 'back') await page.keyboard.press('Escape');
      else await keep.click();
      await keep.waitFor({ state: 'hidden' });
      await open.waitFor({ state: 'visible' });
      assert.equal(new URL(page.url()).pathname, '/profile');
    }
    assert.equal(refreshes.length, 0, 'A valid session survives a fast device clock');
  } finally { await page.close(); }
}

async function register(page, origin, credentials, name) {
  await page.goto(origin);
  await page.getByText('New to Clu? Create Account', { exact: true }).click();
  await page.getByRole('textbox', { name: 'Email address', exact: true }).fill(credentials.email);
  await page.getByPlaceholder('At least 8 characters').fill(credentials.password);
  await page.getByPlaceholder('Enter your password again').fill(credentials.password);
  await page.getByText('Create Account', { exact: true }).click();
  await page.getByPlaceholder('Alex Rivera').fill(name);
  await page.getByRole('switch', { name: 'Show me to other students' }).check();
  await page.getByText('Continue', { exact: true }).click();
  await page.getByText('Hi, ' + name, { exact: true }).waitFor();
}

async function enroll(page, offering) {
  await page.getByText('Add a course', { exact: true }).click();
  // The course picker defaults to the current term. Reuse the exact offering
  // across browsers, including campus, on both a seeded and an imported catalog.
  const add = offering ? page.getByRole('button', { name: 'Add ' + offering, exact: true })
    : page.getByRole('button', { name: /^Add [A-Z]+ [^,]+,/ }).first();
  const label = (await add.getAttribute('aria-label')).slice('Add '.length);
  const dialog = page.getByRole('dialog', { name: /My Courses\?/ });
  for (const choice of ['Escape', 'Cancel', 'Add course']) {
    await add.click();
    await dialog.waitFor();
    assert.ok((await dialog.innerText()).includes(label.split(',')[0]));
    if (choice === 'Escape') await page.keyboard.press('Escape');
    else await dialog.getByRole('button', { name: choice, exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    if (choice !== 'Add course') assert.ok(await add.isEnabled());
  }
  await page.getByText('Course added to My Courses.', { exact: true }).waitFor();
  return label;
}

async function checkConversationLayout(page, peerName) {
  const original = page.viewportSize();
  const inbox = page.getByRole('complementary', { name: 'Conversation inbox' });
  const composer = page.getByLabel('Message text', { exact: true });
  const initialDraft = await composer.inputValue();
  try {
    await composer.fill('Continue this conversation later');
    for (const width of [896, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      // The selected row contains separate profile and conversation buttons.
      const selected = inbox.locator('[aria-current="page"]');
      await selected.getByRole('button', { name: peerName, exact: true }).waitFor();
      await selected.getByRole('button', { name: "View " + peerName + "'s profile", exact: true }).waitFor();
      assert.equal(await selected.count(), 1);
      const rail = await inbox.boundingBox(), input = await composer.boundingBox();
      assert.ok(input.x >= rail.x + rail.width && input.y + input.height <= 801);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await inbox.getByLabel('Search loaded conversations').fill('No matching conversation');
    await inbox.getByText('No conversations match this view.').waitFor();
    await inbox.getByRole('button', { name: 'Clear conversation search' }).click();
    await page.setViewportSize(original);
    await inbox.waitFor({ state: 'detached' });
    assert.equal(await composer.inputValue(), 'Continue this conversation later');
  } finally {
    await page.setViewportSize(original);
    await composer.fill(initialDraft);
  }
}

async function checkHomeColumns(page, courseAction) {
  const requests = page.getByRole('button', { name: 'Find a campus request', exact: true });
  await courseAction.waitFor();
  for (const width of [390, 768, 1024, 1366, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    const course = await courseAction.boundingBox();
    const request = await requests.boundingBox();
    assert.ok(course && request);
    if (width < 896) {
      assert.ok(request.y >= course.y + course.height, 'Courses precede requests on narrow screens');
    } else {
      assert.ok(request.x >= course.x + course.width, 'Requests sit beside current courses');
      assert.ok(Math.abs(request.y - course.y) <= 2, 'First actions align across columns');
      assert.ok(course.width > request.width, 'Courses get the wider column');
      assert.ok(request.x + request.width - course.x <= 1100, 'Desktop content stays readable');
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.setViewportSize({ width: 320, height: 760 });
}

async function checkHomeLayout(page, name) {
  await checkHomeColumns(page, page.getByRole('button', { name: 'Add a course', exact: true }));
  await page.setViewportSize({ width: 320, height: 760 });
  for (const label of ['View points', 'View all courses', 'Add a course', 'Find a campus request']) {
    const control = page.getByRole('button', { name: label, exact: true });
    await control.scrollIntoViewIfNeeded();
    const box = await control.boundingBox();
    assert.ok(box && box.width >= 48 && box.height >= 48, label + ' has a 48px target');
    assert.ok(box.x >= 0 && box.x + box.width <= 320, label + ' fits the viewport');
  }
  const greeting = page.getByText('Hi, ' + name, { exact: true });
  await greeting.scrollIntoViewIfNeeded();
  const greetingBox = await greeting.boundingBox();
  const pointsBox = await page.getByRole('button', { name: 'View points', exact: true }).boundingBox();
  if (greetingBox.y + greetingBox.height > pointsBox.y) {
    await page.screenshot({ path: '.expo/home-web-check.png' });
  }
  assert.ok(greetingBox.y + greetingBox.height <= pointsBox.y,
    'The long greeting stacks above View points: ' + JSON.stringify({ greetingBox, pointsBox }));
  for (const label of ['Home', 'Courses', 'Requests', 'Messages', 'Profile']) {
    const tab = page.getByRole('tab', { name: label, exact: true });
    const box = await tab.boundingBox();
    assert.ok(box && box.width >= 48 && box.height >= 48 && box.x >= 0 && box.x + box.width <= 321,
      label + ' remains reachable in the bottom bar');
    await tab.click();
    await page.locator('[role="tab"][aria-selected="true"]').getByText(label, { exact: true }).waitFor();
  }
  await page.getByRole('tab', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: 'Add a course', exact: true }).waitFor();
}

async function checkLeaderboardSave({ page, account }, backend) {
  const button = name => page.getByRole('button', { name, exact: true });
  const endpoint = backend.url + '/rest/v1/rpc/set_leaderboard_privacy';
  async function save() {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url() === endpoint && r.request().method() === 'POST'),
      button('Save preference').press('Enter'),
    ]);
    return response.json();
  }
  await page.getByRole('tab', { name: 'Requests', exact: true }).click();
  await button('Leaderboard').click();
  await button('Leaderboard privacy').click();
  const fresh = await save();
  assert.equal(fresh.identity_private, true, 'An unchanged private draft is confirmed by the server');
  await button('Close').waitFor({ state: 'hidden' });
  await button('Leaderboard privacy').click();
  await button('Save preference').waitFor();

  // Use a separate login on the local stack while the browser keeps the old
  // choice open. Leave the browser's own network requests untouched.
  const other = createClient(backend.url, backend.key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const login = await other.auth.signInWithPassword(account);
  assert.ifError(login.error);
  const changed = await other.rpc('set_leaderboard_privacy', { p_identity_private: false, p_revision: fresh.revision });
  assert.ifError(changed.error);
  assert.equal(changed.data.identity_private, false);
  const stale = await save();
  assert.equal(stale.code, 'PT409');
  await page.getByText('Your leaderboard preference changed on another device. Refresh to review it.', { exact: true }).waitFor();
  await button('Try again').click();
  await button('Leaderboard privacy').click();
  await page.getByText('Keep my identity private', { exact: true }).click();
  assert.equal((await save()).identity_private, true);
  await button('Close').waitFor({ state: 'hidden' });
  await button('Back to requests').click();
  await page.getByRole('tab', { name: 'Home', exact: true }).click();
}

async function checkHomeRetry(page, code) {
  const course = page.getByRole('button', { name: new RegExp('^' + code + ', .*View classmates$') });
  await course.waitFor();
  const unavailable = route => route.abort();
  await page.route('**/rest/v1/course_memberships?*', unavailable);
  try {
    await page.getByRole('tab', { name: 'Profile', exact: true }).click();
    await page.getByRole('tab', { name: 'Home', exact: true }).click();
    await page.getByText('Unable to refresh your courses. Check your connection and try again.', { exact: true }).waitFor();
    assert.ok(await course.isVisible(), 'An unavailable refresh preserves the existing course');
    assert.equal(await page.getByRole('button', { name: 'Add a course', exact: true }).count(), 0);
    const retry = page.getByRole('button', { name: 'Retry home courses', exact: true });
    await retry.scrollIntoViewIfNeeded();
    const box = await retry.boundingBox();
    assert.ok(box && box.width >= 48 && box.height >= 48 && box.x + box.width <= 320);
  } finally {
    await page.unroute('**/rest/v1/course_memberships?*', unavailable);
  }
  await page.getByRole('button', { name: 'Retry home courses', exact: true }).click();
  await page.getByRole('button', { name: 'Retry home courses', exact: true }).waitFor({ state: 'hidden' });
  await course.waitFor();
}

async function targetFits(page, control, name) {
  // Resizing replaces the desktop masthead with the mobile header. Re-resolve
  // the control on each frame until the visible replacement fits the viewport.
  const deadline = Date.now() + 5000;
  let box;
  do {
    box = await control.evaluate(element => {
      element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const { x, width, height } = element.getBoundingClientRect();
      return { x, width, height };
    });
    if (box.width >= 48 && box.height >= 48 && box.x >= -1 && box.x + box.width <= 321) return;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
  } while (Date.now() < deadline);
  assert.fail(name + ' must fit at 320px with a 48px target. Measured ' + JSON.stringify(box));
}

async function checkResponsivePair(page, first, second) {
  const original = page.viewportSize();
  try {
    for (const width of [390, 896, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      const [left, right] = await Promise.all([first.boundingBox(), second.boundingBox()]);
      assert.ok(left && right, 'Both controls are visible');
      if (width < 896) {
        assert.ok(right.y >= left.y + left.height - 1, 'Content stacks on phones');
      } else {
        assert.ok(right.x >= left.x + left.width - 1, 'Content sits side by side on desktop');
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
  } finally {
    await page.setViewportSize(original);
  }
}

async function checkStudentScreens(page, origin, code) {
  await page.setViewportSize({ width: 320, height: 760 });
  await page.getByRole('tab', { name: 'Courses', exact: true }).click();
  const reviews = page.getByRole('button', { name: new RegExp('^Read reviews for ' + code + ',') });
  await reviews.waitFor();
  await checkResponsivePair(page, page.getByRole('button', { name: 'Browse course reviews' }),
    page.getByRole('textbox', { name: 'Search your courses' }));
  for (const control of [reviews, page.getByRole('button', { name: 'Find classmates in ' + code, exact: true }),
    page.getByRole('button', { name: 'Remove ' + code, exact: true }), page.getByRole('button', { name: 'Add a course', exact: true })]) {
    await targetFits(page, control, await control.getAttribute('aria-label'));
  }
  await reviews.click();
  await page.getByText('Reviews from all terms', { exact: true }).waitFor();
  await checkResponsivePair(page, page.getByRole('heading', { name: 'At a glance' }),
    page.getByTestId('grade-distribution'));
  const writeReview = page.getByRole('button', { name: 'Write a review', exact: true });
  await targetFits(page, writeReview, 'Write a review');
  await writeReview.click();
  await page.getByRole('textbox', { name: 'Your course review', exact: true }).fill('A useful course with interesting practical examples.');
  await targetFits(page, page.getByRole('button', { name: 'Save review', exact: true }), 'Save review');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Back to courses', exact: true }).click();
  await page.getByRole('tab', { name: 'Profile', exact: true }).click();
  const edit = page.getByRole('button', { name: 'Edit profile', exact: true });
  await checkResponsivePair(page, page.getByText('Your points', { exact: true }),
    page.getByRole('heading', { name: 'Your account' }));
  await targetFits(page, edit, 'Edit profile');
  await edit.click();
  const major = page.getByRole('textbox', { name: 'Major (optional)', exact: true });
  await checkResponsivePair(page, major, page.getByLabel('Search interests', { exact: true }));
  await major.fill('Computing Science and Interactive Arts');
  const instagram = page.getByRole('textbox', { name: 'Instagram username', exact: true });
  const sharing = page.getByRole('switch', { name: 'Show my Instagram', exact: true });
  assert.ok(await sharing.isDisabled());
  await instagram.fill('clu_fixture');
  const sharingLabel = page.getByText('Show my Instagram', { exact: true });
  const portrait = sharing.locator('..').locator('img');
  const hiddenImage = await portrait.evaluate(async img => { await img.decode(); return img.currentSrc; });
  await sharingLabel.scrollIntoViewIfNeeded();
  const labelBox = await sharingLabel.boundingBox();
  assert.ok(labelBox);
  await page.mouse.click(labelBox.x + 5, labelBox.y + labelBox.height / 2);
  assert.ok(await sharing.isChecked(), 'Clicking the visible label toggles profile sharing');
  const sharedImage = await portrait.evaluate(async img => { await img.decode(); return img.currentSrc; });
  assert.notEqual(sharedImage, hiddenImage, 'Sharing switches to the smiling portrait');
  await instagram.fill('');
  assert.ok(await sharing.isDisabled());
  assert.equal(await sharing.isChecked(), false);
  const clearedImage = await portrait.evaluate(async img => { await img.decode(); return img.currentSrc; });
  assert.equal(clearedImage, hiddenImage, 'Clearing the link restores the masked portrait');
  await targetFits(page, page.getByRole('button', { name: 'Save Changes', exact: true }), 'Save profile');
  await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
  await page.getByText('Profile updated.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Back from Edit Profile', exact: true }).click();
  await edit.waitFor();
  const direct = await page.context().newPage();
  try {
    const back = direct.getByRole('button', { name: 'Back from Edit Profile', exact: true });
    const profile = direct.getByRole('button', { name: 'Edit profile', exact: true });
    await direct.goto(origin + '/profile/settings');
    await back.click();
    await profile.waitFor();
    await profile.click();
    await back.waitFor();
    await direct.reload();
    await back.click();
    await profile.waitFor();
    assert.equal(new URL(direct.url()).pathname, '/profile');
  } finally { await direct.close(); }
  await openRoute(page, origin + '/notification-preferences');
  const pushSwitch = page.getByRole('switch', { name: 'Allow push notifications', exact: true });
  await pushSwitch.waitFor();
  await checkResponsivePair(page, page.getByRole('heading', { name: 'Alerts outside the app' }), pushSwitch);
  await targetFits(page, page.getByRole('button', { name: 'Back', exact: true }), 'Push settings Back');
  await openRoute(page, origin);
}

async function checkCourseReviewBack(page, origin) {
  const search = page.getByRole('textbox', { name: 'Search by course code or title' });
  const back = page.getByRole('button', { name: 'Back', exact: true });
  await page.goto(origin + '/courses/review-directory');
  await search.waitFor();
  await checkResponsivePair(page, search, page.locator('#clu-directory-results'));
  await back.click();
  await page.getByRole('tab', { name: 'Home', selected: true }).waitFor();

  await page.getByRole('tab', { name: 'Courses', exact: true }).click();
  await page.getByRole('button', { name: 'Browse course reviews' }).click();
  await search.fill('CMPT');
  await back.click();
  await page.getByRole('tab', { name: 'Courses', selected: true }).waitFor();

  await page.goto(origin + '/courses/reviews?code=CMPT+120');
  await page.getByRole('button', { name: 'Back to courses', exact: true }).click();
  await search.waitFor();
  await page.reload();
  await back.click();
  await page.getByRole('tab', { name: 'Home', selected: true }).waitFor();
}

async function run() {
  const backend = localClientConfig();
  const folder = path.resolve(process.argv[2] || '.expo/task12-web');
  assert.ok(fs.existsSync(path.join(folder, 'index.html')), 'Export the local web app before running the browser test');
  const files = serveStatic(folder, { extensions: ['html'] });
  const serveApp = (req, res) => files(req, res, () => {
    // Match the exported dynamic route template when a test reloads a concrete
    // student, request or conversation URL (a production host needs this too).
    const match = /^\/(students|requests|messages)\/[0-9a-f-]{36}\/?$/.exec(new URL(req.url, 'http://localhost').pathname);
    if (!match) { res.writeHead(404).end(); return; }
    req.url = '/' + match[1] + '/%5Bid%5D.html';
    files(req, res, () => res.writeHead(404).end());
  });
  const server = http.createServer(serveApp);
  const recovery = http.createServer(serveApp);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const accounts = [];
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    await require('./browser-credential-storage.cjs').checkWebCredentialUpgrade(browser, origin, backend);
    const students = [];
    for (const role of ['Poster', 'Helper']) {
      const account = createStudentFixture();
      accounts.push(account);
      const name = role + ' Alexandria Montgomery-Wellington ' + account.email.slice(8, 16);
      const context = await browser.newContext({ viewport: { width: 480, height: 920 }, serviceWorkers: 'block' });
      // A stale export configured for a hosted backend must never create accounts there.
      await context.route('**/*', route => {
        const target = new URL(route.request().url()).origin;
        return target === origin || target === backend.url ? route.continue() : route.abort();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      await register(page, origin, account, name);
      students.push({ page, name, account });
    }
    const [poster, helper] = students;
    console.log('PASS two browser sessions register and complete discoverable profiles');
    await checkHomeLayout(poster.page, poster.name);
    console.log('PASS narrow Home layout and all five bottom-tab destinations');
    await checkLeaderboardSave(poster, backend);
    console.log('PASS unchanged leaderboard privacy saves check fresh and stale revisions');

    await poster.page.getByText('Profile', { exact: true }).last().click();
    await logOutFromProfile(poster.page, backend.url);
    await poster.page.getByRole('textbox', { name: 'Email address', exact: true }).fill(accounts[0].email);
    await poster.page.getByPlaceholder('Enter your password').fill(accounts[0].password);
    await poster.page.getByText('Sign In', { exact: true }).click();
    await poster.page.getByText('Hi, ' + poster.name).waitFor();
    const sessionKey = 'sb-' + new URL(backend.url).hostname.split('.')[0] + '-auth-token';
    assert.equal(await poster.page.evaluate(async key => {
      if (localStorage.getItem(key) || sessionStorage.getItem(key)) return false;
      const db = await new Promise((resolve, reject) => {
        const open = indexedDB.open('campusclutch-deletion-receipts');
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      try {
        const record = await new Promise((resolve, reject) => {
          const read = db.transaction('receipts').objectStore('receipts').get(key);
          read.onsuccess = () => resolve(read.result);
          read.onerror = () => reject(read.error);
        });
        return record?.ciphertext instanceof ArrayBuffer && record.key instanceof CryptoKey && !record.key.extractable;
      } finally { db.close(); }
    }, sessionKey), true, 'Web login is persisted with a non-extractable encryption key');
    await reloadSignedIn(poster.page, accounts[0]);
    await poster.page.getByText('Hi, ' + poster.name).waitFor();
    console.log('PASS sign-out, fresh sign-in and session restoration on reload');

    await checkProfileReturn(poster.page.context(), origin);
    console.log('PASS fast clock, restored session and cancellation of account deletion by button and Back');
    await checkCourseReviewBack(poster.page, origin);
    console.log('PASS Back from direct and refreshed course search reaches Home, in-app search returns to Courses, and a direct review returns to search');
    await require('./browser-back-navigation.cjs').checkDirectPageBack(poster.page.context(), origin);
    console.log('PASS direct and refreshed course, student and request screens return to their tabs');

    const offering = await enroll(poster.page);
    await openRoute(poster.page, origin);
    await checkHomeColumns(poster.page, poster.page.getByRole('button', { name: /View classmates$/ }).first());
    await checkHomeRetry(poster.page, offering.split(',')[0]);
    console.log('PASS Home retains current courses through failed refresh and reconnects with Retry');
    await checkStudentScreens(poster.page, origin, offering.split(',')[0]);
    console.log('PASS narrow Courses, review editor, profile editing and notification settings');
    await enroll(helper.page, offering);
    await helper.page.setViewportSize({ width: 320, height: 760 });
    await helper.page.getByRole('button', { name: 'Classmates for ' + offering, exact: true }).click();
    await targetFits(helper.page, helper.page.getByLabel("View " + poster.name + "'s profile", { exact: true }), 'Classmate profile');
    await helper.page.getByLabel("View " + poster.name + "'s profile", { exact: true }).click();
    await helper.page.waitForURL(/\/students\//);
    await checkResponsivePair(helper.page, helper.page.getByRole('button', { name: 'Report student', exact: true }),
      helper.page.getByText('Student Details', { exact: true }));
    const sharedProfile = helper.page.url();
    await openRoute(helper.page, origin + '/profile');
    await logOutFromProfile(helper.page, backend.url);
    const emailField = helper.page.getByRole('textbox', { name: 'Email address', exact: true });
    await helper.page.goto(sharedProfile);
    await emailField.waitFor();
    await helper.page.reload();
    await emailField.fill(accounts[1].email);
    await helper.page.getByPlaceholder('Enter your password').fill(accounts[1].password);
    await helper.page.getByText('Sign In', { exact: true }).click();
    await helper.page.waitForURL(sharedProfile);
    const secondTab = await helper.page.context().newPage();
    try {
      await secondTab.goto(sharedProfile);
      await secondTab.getByRole('button', { name: 'Report student', exact: true }).waitFor();
      await secondTab.reload();
      await secondTab.getByRole('button', { name: 'Report student', exact: true }).waitFor();
      assert.equal(secondTab.url(), sharedProfile);
    } finally { await secondTab.close(); }
    console.log('PASS protected profile link after login, new tab and refresh');
    await require('./browser-safety-report.cjs').checkStudentReport(helper.page, accounts[1]);
    const posterProfileUrl = helper.page.url();
    await helper.page.getByRole('button').filter({ has: helper.page.getByText('Message', { exact: true }) }).click();
    const body = 'Hello from ' + helper.name;
    await helper.page.setViewportSize({ width: 320, height: 500 });
    await helper.page.getByLabel('Message text', { exact: true }).fill(body);
    const conversationUrl = helper.page.url();
    const peerProfile = helper.page.getByRole('button', { name: "View " + poster.name + "'s profile", exact: true });
    await targetFits(helper.page, peerProfile, 'Conversation profile');
    await peerProfile.click();
    await helper.page.waitForURL(posterProfileUrl);
    await helper.page.getByText(poster.name, { exact: true }).filter({ visible: true }).waitFor();
    await helper.page.getByRole('button', { name: 'Back from Student Profile', exact: true }).click();
    await helper.page.waitForURL(conversationUrl);
    assert.equal(await helper.page.getByLabel('Message text', { exact: true }).inputValue(), body,
      'Opening the conversation peer profile and returning preserves the unsent message');
    console.log('PASS the DM header opens the correct profile and Back preserves the draft at 320px width');
    const blockMessages = route => route.abort();
    await helper.page.route('**/rest/v1/**', blockMessages);
    try {
      await helper.page.getByRole('button', { name: 'Send message', exact: true }).click();
      const retry = helper.page.getByRole('button', { name: 'Retry saved message', exact: true });
      // A saved retry ID exists before the network request starts. Keep the
      // connection offline until the failed send has reached the recovery UI.
      await helper.page.getByText(/Unable to confirm the message status/).first().waitFor({ timeout: 30000 });
      await helper.page.getByRole('button', { name: 'Discard saved attempt', exact: true }).waitFor();
      assert.ok(await retry.isEnabled(), 'The failed message can be retried');
      const box = await retry.boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height <= 501,
        'Offline Retry stays inside the short viewport');
      assert.equal(await helper.page.getByLabel('Message text', { exact: true }).inputValue(), body);
    } finally {
      await helper.page.unroute('**/rest/v1/**', blockMessages);
    }
    await helper.page.getByRole('button', { name: 'Retry saved message', exact: true }).click();
    await helper.page.getByText(body, { exact: true }).waitFor();
    assert.equal(await helper.page.getByText(body, { exact: true }).count(), 1);
    await checkConversationLayout(helper.page, poster.name);
    console.log('PASS desktop inbox selection and search alongside a conversation, and draft retention across resizing');
    await helper.page.setViewportSize({ width: 320, height: 760 });
    console.log('PASS offline DM retains its message and exposes Retry in a short viewport, then sends once');
    console.log('PASS classmates find each other, open a profile and send a direct message');

    await openRoute(poster.page, origin);
    await poster.page.getByRole('tab', { name: 'Messages, 1 unread messages', exact: true }).waitFor();
    await poster.page.getByRole('button', { name: /^Notifications,/ }).click();
    const messageNotice = poster.page.getByRole('button', { name: /^New message\./ });
    await checkResponsivePair(poster.page, messageNotice.getByTestId('notification-title'), messageNotice.getByTestId('notification-time'));
    await messageNotice.click();
    await poster.page.getByText(body, { exact: true }).waitFor();
    console.log('PASS the notification opens the conversation containing the new message');

    await openRoute(poster.page, origin);
    await openRoute(helper.page, origin);
    await poster.page.setViewportSize({ width: 480, height: 920 });
    await require('./browser-request-offer.cjs').checkRequestOffer(poster.page, helper.page, 'Study with ' + helper.name);
    console.log('PASS all four request forms, posting, offering help and opening the offer notification');
    await require('./browser-safety-report.cjs').checkRequestReport(poster.page, helper.page, accounts[1], accounts[0]);
    await require('./browser-student-blocks.cjs').checkStudentBlocks({ poster, helper, origin, posterProfileUrl, conversationUrl, body });
    await require('./browser-content-safety-reports.cjs').checkContentSafetyReports({
      poster, helper, origin, authOrigin: backend.url, accounts, conversationUrl, body, offering,
    });
    // A second origin has no access to the original site's saved sessions.
    recovery.listen(0, '127.0.0.1');
    await once(recovery, 'listening');
    await require('./browser-team-recovery.cjs').checkTeamRecovery(
      browser, 'http://127.0.0.1:' + recovery.address().port, students);
  } finally {
    try {
      if (browser) await browser.close();
    } finally {
      await new Promise(resolve => server.close(resolve));
      if (recovery.listening) await new Promise(resolve => recovery.close(resolve));
      cleanupStudentFixtures(accounts);
    }
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });

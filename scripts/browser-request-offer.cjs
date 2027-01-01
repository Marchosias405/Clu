const assert = require('node:assert/strict');
const { openRoute } = require('./browser-auth-navigation.cjs');

async function checkVisibleBounds(locator, screenWidth, minimumHeight = 0) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= screenWidth + 1,
    'Content should fit horizontally inside the screen');
  assert.ok(box.height >= minimumHeight, 'Actions should have enough height to tap');
  assert.ok(await locator.evaluate(element => element.scrollWidth <= element.clientWidth + 1),
    'Text should wrap without being cut off');
}

async function checkRequestColumns(page, first, second) {
  const original = page.viewportSize();
  try {
    for (const width of [390, 896, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      const [a, b] = await Promise.all([first.boundingBox(), second.boundingBox()]);
      assert.ok(a && b, 'Both request controls are present');
      if (width < 896) assert.ok(b.y >= a.y + a.height - 1, 'Request controls stack on phones');
      else assert.ok(b.x >= a.x + a.width - 1, 'Request controls sit beside each other on desktop');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
  } finally {
    await page.setViewportSize(original);
  }
}

// The fixture contains a single, newly created helper with no previous jobs.
async function openPendingOffer(poster) {
  await poster.getByRole('heading', { name: 'Offering help', exact: true }).waitFor();
  await poster.getByRole('button').filter({ has: poster.getByLabel('No published ratings', { exact: true }) }).click();
  await poster.getByRole('button', { name: /^Add .+ for 5 pts$/ }).waitFor();
}

async function checkRequestOffer(poster, helper, title) {
  const origin = new URL(poster.url()).origin;
  await poster.getByText('Requests', { exact: true }).click();
  await poster.getByRole('button', { name: 'Post a request', exact: true }).click();
  const originalViewport = poster.viewportSize();
  const types = ['Delivery', 'Event help', 'Study help', 'Other'];
  const input = name => poster.getByLabel(name, { exact: true });
  const next = poster.getByRole('button', { name: 'Next', exact: true });
  await next.click();
  await poster.getByRole('alert').filter({ hasText: /title/i }).waitFor();
  for (const type of ['Event help', 'Study help', 'Other', 'Delivery']) {
    await poster.getByRole('button', { name: /^Request type,/ }).click();
    const options = poster.getByRole('radio');
    await options.first().waitFor();
    assert.equal(await options.count(), types.length);
    await options.filter({ has: poster.getByText(type, { exact: true }) }).click();
    await options.first().waitFor({ state: 'hidden' });
    await poster.getByRole('button', { name: 'Request type, ' + type, exact: true }).waitFor();
    await input(type === 'Delivery' ? 'From' : 'Location').waitFor();
    assert.equal(await input('To').count(), type === 'Delivery' ? 1 : 0);
    assert.equal(await poster.getByRole('button', { name: /^Campus,/ }).count(), 0);
  }
  const from = 'SFU Bookstore';
  const to = 'Library third floor study room beside the elevators';
  await input('Title').fill(title);
  await input('From').fill(from);
  await input('To').fill(to);
  await input('Description').fill('Please bring a pair of study guides to the library.');
  await poster.setViewportSize({ width: 320, height: originalViewport.height });
  for (const field of ['Title', 'From', 'To', 'Description']) {
    const bounds = await input(field).boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 321, field + ' fits on a narrow phone');
  }
  assert.equal(await input('Title').inputValue(), title);
  assert.equal(await input('To').inputValue(), to);
  await next.click();
  assert.equal(await input('People needed').inputValue(), '1');
  await input('Points per person').fill('5');
  await poster.getByRole('button', { name: /^Posting expires, .+, Vancouver time$/ }).waitFor();
  await poster.getByRole('button', { name: 'Post request', exact: true }).click();
  await poster.waitForURL(/\/requests\/[a-f0-9-]{36}\/?$/i);
  const requestPath = new URL(poster.url()).pathname;
  await poster.getByRole('heading', { name: title, exact: true }).waitFor();
  await poster.getByRole('button', { name: /^Details/ }).click();
  await checkVisibleBounds(poster.getByText(from, { exact: true }), 320);
  await checkVisibleBounds(poster.getByText(to, { exact: true }), 320);
  await checkVisibleBounds(poster.getByRole('button', { name: 'Edit Request', exact: true }), 320, 48);
  await checkVisibleBounds(poster.getByRole('button', { name: 'Cancel Request', exact: true }), 320, 48);
  await poster.setViewportSize(originalViewport);

  await helper.setViewportSize({ width: 320, height: originalViewport.height });
  await helper.getByText('Requests', { exact: true }).click();
  const viewRequest = helper.getByRole('button', { name: 'View ' + title, exact: true });
  const all = helper.getByRole('button', { name: 'Request type, All types', exact: true });
  await viewRequest.waitFor();
  await checkRequestColumns(helper, all, viewRequest);
  await checkVisibleBounds(all, 320, 48);
  await all.click();
  const choices = helper.getByRole('radio');
  await choices.first().waitFor();
  assert.equal(await choices.count(), types.length + 1);
  for (const label of ['All types', ...types]) {
    await checkVisibleBounds(choices.filter({ has: helper.getByText(label, { exact: true }) }), 320, 48);
  }
  await helper.keyboard.press('Escape');
  await choices.first().waitFor({ state: 'hidden' });
  await all.click();
  await helper.getByRole('radio', { name: 'Delivery', exact: true }).click();
  await choices.first().waitFor({ state: 'hidden' });
  await helper.getByRole('button', { name: 'Request type, Delivery', exact: true }).waitFor();
  await checkVisibleBounds(viewRequest, 320, 48);
  await checkVisibleBounds(helper.getByRole('button', { name: /^My offers/ }), 320, 48);
  const requestQuery = '**/rest/v1/requests?*';
  await helper.route(requestQuery, route => {
    const id = new URL(route.request().url()).searchParams.get('id');
    return id === 'eq.' + requestPath.split('/').pop() ? route.abort() : route.fallback();
  });
  await viewRequest.click();
  await helper.waitForURL(url => url.pathname === requestPath);
  await helper.getByText('Unable to load request', { exact: true }).waitFor();
  const retry = helper.getByRole('button', { name: 'Retry', exact: true });
  const back = helper.getByRole('button', { name: 'Back to Requests', exact: true });
  await checkVisibleBounds(retry, 320, 48);
  await checkVisibleBounds(back, 320, 48);
  const retryBox = await retry.boundingBox();
  const backBox = await back.boundingBox();
  assert.ok(backBox.y >= retryBox.y + retryBox.height + 8, 'Retry and Back should be separate targets');
  await helper.unroute(requestQuery);
  await retry.click();
  await helper.getByText(title, { exact: true }).filter({ visible: true }).waitFor();
  await helper.setViewportSize(originalViewport);
  const note = 'I can bring the study guides.';
  const offer = helper.getByRole('button', { name: 'Offer help', exact: true });
  const message = helper.getByLabel('Optional offer message', { exact: true });
  const confirm = helper.getByRole('button', { name: 'Confirm offer', exact: true });
  await offer.click();
  await helper.getByText('Offer help for 5 pts?', { exact: true }).waitFor();
  await message.fill(note);
  await helper.getByRole('button', { name: 'Cancel', exact: true }).click();
  await message.waitFor({ state: 'hidden' });
  await offer.click();
  assert.equal(await message.inputValue(), note);
  await confirm.click();
  const pending = helper.getByText('Your offer is pending', { exact: true });
  await pending.waitFor();
  await helper.getByRole('button', { name: 'Withdraw offer', exact: true }).click();
  await helper.getByRole('dialog', { name: 'Withdraw offer?' }).getByRole('button', { name: 'Withdraw', exact: true }).click();
  const replacement = "I'm available after class.";
  await helper.getByRole('button', { name: 'Offer again', exact: true }).click();
  await message.fill(replacement);
  await confirm.click();
  await pending.waitFor();
  assert.equal(await helper.getByRole('button', { name: 'Withdraw offer', exact: true }).count(), 1);
  await helper.getByRole('button', { name: 'Back', exact: true }).click();
  await helper.getByRole('button', { name: /^My offers/ }).click();
  const refreshOffers = helper.getByRole('button', { name: 'Refresh offers', exact: true });
  await refreshOffers.waitFor();
  await checkRequestColumns(helper, helper.getByRole('heading', { name: 'My offers', exact: true }), refreshOffers);
  await helper.getByRole('button', { name: 'View request', exact: true }).click();
  await helper.waitForURL(url => url.pathname === requestPath);
  await openRoute(poster, origin + '/');
  await poster.getByRole('button', { name: /^Notifications, \d+ unread$/ }).click();
  await poster.getByRole('button', { name: /^New offer to help\./ }).first().click();
  await poster.waitForURL(url => url.pathname === requestPath);
  await poster.getByText(title, { exact: true }).waitFor({ state: 'visible' });
  await openPendingOffer(poster);
  await poster.getByText(replacement, { exact: true }).waitFor({ state: 'visible' });
  assert.equal(await poster.getByText(note, { exact: true }).count(), 0);
  await poster.getByRole('button', { name: 'Cancel', exact: true }).click();
}

module.exports = { checkRequestOffer, openPendingOffer };

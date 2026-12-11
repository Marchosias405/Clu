// Exercise in-app navigation without replacing the current document.
async function openRoute(page, url) {
  // Reopening a URL should mount the screen again, including lists whose
  // selected item lives in component state instead of the URL.
  if (new URL(url).href === page.url() && new URL(url).pathname !== '/') {
    await openRoute(page, new URL(url).origin);
    await page.getByRole('tab', { name: 'Home', exact: true }).waitFor();
  }
  await page.evaluate(destination => {
    const next = new URL(destination, window.location.href);
    if (next.origin !== window.location.origin) throw Error('Expected a same-origin app route');
    window.history.pushState(null, '', next.href);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, url);
}

async function reloadSignedIn(page) {
  await page.reload();
}

async function logOutFromProfile(page, authOrigin) {
  const button = page.getByRole('button', { name: 'Log Out', exact: true });
  // On a narrow profile, loading wallet and rating cards can move this row
  // between pointer down and up. Enter activates the focused account action.
  const [response] = await Promise.all([
    page.waitForResponse(res => res.request().method() === 'POST'
      && res.url().split('?')[0] === authOrigin + '/auth/v1/logout'),
    button.press('Enter'),
  ]);
  if (!response.ok()) throw Error('Profile sign-out returned HTTP ' + response.status());
  await page.getByRole('textbox', { name: 'Email address', exact: true }).waitFor();
}

module.exports = { openRoute, reloadSignedIn, logOutFromProfile };

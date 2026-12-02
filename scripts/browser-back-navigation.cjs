// A fresh document has no previous screen in the app's navigation stack.
async function checkDirectPageBack(context, origin, activate = button => button.click()) {
  const unavailableId = '00000000-0000-4000-8000-000000000000';
  const cases = [
    ['/courses/add', 'Back to My Courses', '/courses'],
    ['/courses/classmates', 'Back from classmates', '/courses'],
    ['/students/' + unavailableId, 'Back from Student Profile', '/courses'],
    ['/students/' + unavailableId, 'Go Back', '/courses'],
    ['/requests/offers', 'Back to requests', '/requests'],
    ['/requests/create', 'Back', '/requests'],
    ['/requests/' + unavailableId, 'Back', '/requests'],
    ['/requests/' + unavailableId, 'Back to Requests', '/requests'],
  ];
  const tab = await context.newPage();
  try {
    for (const [path, label, destination] of cases) {
      for (const refresh of [false, true]) {
        await tab.goto(origin + path);
        const back = tab.getByRole('button', { name: label, exact: true });
        await back.waitFor();
        if (refresh) await tab.reload();
        await activate(back);
        await tab.waitForURL(origin + destination, { timeout: 10000 }).catch(cause => {
          throw new Error(`${label} on ${refresh ? 'refreshed' : 'direct'} ${path} ended at ${new URL(tab.url()).pathname}, expected ${destination}`, { cause });
        });
        await tab.getByRole('tab', { selected: true, name: destination === '/courses' ? 'Courses' : 'Requests' }).waitFor();
      }
    }
  } finally {
    await tab.close();
  }
}

module.exports = { checkDirectPageBack };

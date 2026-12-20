const assert = require('node:assert/strict');
const { handle } = require('./email-link-test-helpers.cjs');

// No Auth server or mail delivery is required for the public callback.
async function checkCallback() {
  const url = 'https://preview.example.test/functions/v1/email-verified';
  const expired = 'error=access_denied&error_code=otp_expired&error_description=private-error';
  for (const query of [
    '', '?code=', '?code=private-code', '?error=private-error', '?error_code=private-error',
    '?error_description=private-error&code=private-code', `?${expired}#${expired}`,
    '?error_code=otp_expired&code=private-code&email=private-email&redirect_to=private-url',
  ]) {
    const response = handle(new Request(url + query));
    const text = await response.text();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('location'), null);
    assert.match(text, /^Clu\n/);
    assert.ok(text.trim().split('\n').every(line => line.length <= 36), 'Keep each line legible on small screens');
    assert.match(text, /Return to Clu and sign in[\s\S]*If Clu asks you to verify again,\s+tap Resend Verification Email/);
    assert.doesNotMatch(text, /private-|access_denied|otp_expired|verification complete|your email is confirmed/i);
    if (query.includes('otp_expired')) {
      assert.match(text, /Your email may already be confirmed/);
      assert.match(text, /already used\s+or has expired/);
      assert.match(text, /Already signed in to this account\?\s+You're all set/);
    } else if (query.includes('error')) {
      assert.match(text, /This link didn't confirm your email/);
      assert.doesNotMatch(text, /expired|already used/);
    } else {
      assert.doesNotMatch(text, /expired|didn't confirm/);
    }
  }
  assert.equal(handle(new Request(url, { method: 'POST' })).status, 405);
  assert.equal(await handle(new Request(url, { method: 'HEAD' })).text(), '');
  console.log('PASS email callback guides sign-in and resend without exposing secrets or claiming account status');
}

module.exports = checkCallback;
if (require.main === module) checkCallback().catch(error => { console.error(error); process.exitCode = 1; });

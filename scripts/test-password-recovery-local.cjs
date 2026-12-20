/* global __dirname */
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { createClient } = require('@supabase/supabase-js');
const { chromium } = require('playwright-core');
const serveStatic = require('serve-static');
const { buildRecoverySite } = require('./build-password-recovery-site.cjs');
const { createStudentFixture, cleanupStudentFixtures, localClientConfig, localSql } = require('./local-student-fixtures.cjs');
const { readMailHtml, readMailLink, cleanupMail } = require('./email-link-test-helpers.cjs');
const vm = require('node:vm');
const ts = require('typescript');
const mfaOnly = process.argv.includes('--mfa-only');
const {url,key} = mfaOnly ? {url:'http://127.0.0.1:54321',key:'sb_publishable_mock'} : localClientConfig();
const fresh=()=>createClient(url,key,{auth:{flowType:'pkce',persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
const recoveryExports={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/lib/passwordRecovery.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:recoveryExports,URL,require(name){
  if(name==='@/lib/env') return {env:{supabaseUrl:url,supabasePublishableKey:key}};
  assert.equal(name,'@supabase/supabase-js');return {createClient};
}});
const origin='http://127.0.0.1:54731',target=origin+'/reset-password.html';
const fixtures=[],emails=new Set();
async function student(){
  const user=createStudentFixture();fixtures.push(user);
  const signup=await fresh().auth.signUp(user);assert.equal(signup.error,null);
  if(!signup.data.session){await readMailLink(user.email,emails);localSql(`update auth.users set email_confirmed_at=now() where email='${user.email}';`);}
  return user;
}
async function resetLink(user){assert.equal(await recoveryExports.sendPasswordRecoveryEmail(user.email),null);return readMailLink(user.email,emails);}
async function checkResetAlert(page, kind) {
  const alert = page.getByRole('alert');
  await alert.waitFor();
  assert.match(await alert.innerText(), new RegExp(`This reset ${kind} is invalid, expired, or already used.*Forgot password`));
  assert.ok(await alert.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return document.activeElement === el && rect.top >= 0 && rect.bottom <= innerHeight;
  }), 'The reset warning receives focus and is visible on a small screen');
  assert.ok(await page.locator('#form').isHidden());
  assert.equal(await page.locator('#reset-code').inputValue(), '');
  assert.equal(page.url(), target);
}
async function fill(page,password,confirm=password){await page.getByLabel('New password',{exact:true}).fill(password);await page.getByLabel('Confirm new password',{exact:true}).fill(confirm);}
// Mock only Auth in this browser context to exercise retries and failed step-ups
// independently of the authenticator clock and the local stack's email limits.
async function checkAuthenticator(browser) {
  const page = await browser.newPage({ viewport:{ width:320, height:480 } });
  page.setDefaultTimeout(5000);
  const user = { id:'student', factors:[
    { id:'unused', status:'unverified', factor_type:'totp' },
    { id:'primary', status:'verified', factor_type:'totp', friendly_name:'Phone' },
    { id:'backup', status:'verified', factor_type:'totp', friendly_name:'Backup' },
  ] };
  let checks = 0, redemptions = 0, challenges = 0;
  const updates = [], codes = [];
  await page.route(url + '/auth/v1/**', async route => {
    const request = route.request();
    const path = request.url().slice((url + '/auth/v1/').length);
    const auth = request.headers().authorization;
    const reply = (status, json = {}) => route.fulfill({status, json});
    if (path === 'verify') {
      redemptions++;
      return reply(200, {access_token:'recovery'});
    }
    if (path === 'user' && request.method() === 'GET' && auth === 'Bearer recovery') {
      if (++checks === 1) return reply(503);
      return reply(200, user);
    }
    if (path === 'factors/backup/challenge' && auth === 'Bearer recovery') {
      return reply(200, { id:'challenge-' + ++challenges });
    }
    if (path === 'factors/backup/verify' && auth === 'Bearer recovery') {
      const body = request.postDataJSON();
      codes.push(body);
      if (body.code === '111111') return reply(422, {error_code:'mfa_verification_failed'});
      if (body.code === '222222') return reply(200, {user:{id:'different'}, access_token:'wrong'});
      return reply(200, {user, access_token:'verified'});
    }
    if (path === 'user' && request.method() === 'PUT' && auth === 'Bearer recovery') {
      return reply(401, { error_code:'insufficient_aal' });
    }
    if (path === 'user' || path === 'logout?scope=global') {
      updates.push([request.method(), path, auth]);
      return reply(200);
    }
    return reply(400);
  });
  await page.goto(target);
  await page.getByLabel('Account email').fill('student@example.test');
  await page.getByLabel('Reset code').fill('024680');
  await page.getByRole('button', {name:'Verify code'}).click();
  await page.getByRole('button', {name:'Retry account check'}).click();
  await page.getByLabel('Authenticator', {exact:true}).selectOption('backup');
  assert.equal(redemptions, 1);
  assert.equal(await page.locator('#device option').count(), 2);
  const code = page.getByLabel('Authenticator code');
  const verify = page.getByRole('button', {name:'Verify authenticator code'});
  for (const [value, expected] of [['111111', /didn’t work/], ['222222', /Couldn’t verify/]]) {
    await code.fill(value);
    await verify.click();
    await page.getByText(expected).waitFor();
    assert.ok(await page.locator('#form').isHidden());
    assert.equal(await code.inputValue(), '');
    assert.deepEqual(updates, []);
  }
  await code.fill('012345');
  await verify.evaluate(button => { button.click(); button.click(); });
  await fill(page, 'new-password');
  assert.deepEqual(codes, ['111111','222222','012345'].map((code, i) => ({challenge_id:'challenge-' + (i+1), code})));
  await page.getByRole('button',{name:'Save new password'}).click();
  await page.getByRole('heading',{name:'Password updated'}).waitFor();
  assert.deepEqual(updates, [['PUT','user','Bearer verified'],['POST','logout?scope=global','Bearer verified']]);
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  await page.goto(target + '#access_token=recovery&type=recovery');
  await code.waitFor();
  assert.ok(await page.locator('#form').isHidden());
  assert.equal(page.url(), target);
  const backup = user.factors.pop();
  user.factors.pop(); // Only an unverified factor remains.
  await page.goto(target + '#recovery_hash=0123456789abcdef');
  await page.getByRole('button', {name:'Continue to password reset'}).click();
  await fill(page, 'new-password');
  assert.ok(await code.isHidden());
  user.factors.push(backup); // Another device finishes enrollment before save.
  await page.getByRole('button', {name:'Save new password'}).click();
  await code.waitFor();
  assert.ok(await page.locator('#device').isHidden());
  assert.equal(await page.locator('#password').inputValue(), '');
  assert.equal(await page.locator('#confirm').inputValue(), '');
  assert.equal(redemptions, 2);
  await page.close();
  console.log('PASS MFA reset handles account-check retries, wrong codes, account mismatch, multiple factors, upgraded tokens and legacy links');
}
async function main(){
  const output=path.resolve(mfaOnly ? '.expo/password-recovery-mfa' : '.expo/password-recovery-site');
  const {headers}=buildRecoverySite(output,[{url,key,directory:''}]);
  const files=serveStatic(output,{setHeaders(res){for(const [name,value] of Object.entries(headers))res.setHeader(name,value);}});
  const server=http.createServer((req,res)=>files(req,res,()=>res.writeHead(404).end()));
  server.listen(54731,'127.0.0.1');await once(server,'listening');
  let browser;
  try {
    browser=await chromium.launch({channel:'chrome',headless:true});
    await checkAuthenticator(browser);
    if (mfaOnly) return;
    const user=await student(),link=await resetLink(user),newPassword=randomBytes(24).toString('hex');
    const original = fresh();
    const priorLogin = await original.auth.signInWithPassword(user);
    assert.ok(!priorLogin.error && priorLogin.data.session, 'Fixture has a prior device session');
    const context=await browser.newContext({viewport:{width:390,height:844}});
    const page=await context.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
    let puts = 0;
    let recoverySessionId;
    let accessLifetime;
    page.on('request', request => {
      if (request.method() === 'PUT') puts++;
      if (request.url() === url + '/auth/v1/user' && request.method() === 'GET') {
        const jwt = request.headers().authorization.split('.')[1];
        const claims = JSON.parse(Buffer.from(jwt, 'base64url').toString());
        recoverySessionId = claims.session_id;
        accessLifetime = claims.exp - claims.iat;
      }
    });
    await page.goto(link);await page.getByLabel('New password',{exact:true}).waitFor();
    assert.equal(page.url(),target,'Link credentials are removed from URL/history');
    assert.match(recoverySessionId, /^[0-9a-f-]{36}$/);
    function recoverySessionCount() {
      return localSql(`select count(*) from auth.sessions s join auth.users u on u.id = s.user_id
        where s.id = '${recoverySessionId}' and u.email = '${user.email}';`);
    }
    assert.equal(recoverySessionCount(), '1');
    assert.ok(accessLifetime > 0, 'Access-token lifetime is measured separately from session revocation');
    assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
    assert.equal((await context.cookies()).length,0);
    await fill(page,'short');await page.getByRole('button',{name:'Save new password'}).click();
    await page.getByText('Use a password with 8 to 128 characters.').waitFor();assert.equal(puts,0);
    await fill(page,newPassword,'mismatch');await page.getByRole('button',{name:'Save new password'}).click();
    await page.getByText('The passwords do not match.').waitFor();assert.equal(puts,0);
    await fill(page,newPassword);await page.setViewportSize({width:320,height:360});
    await page.getByRole('button',{name:'Save new password'}).scrollIntoViewIfNeeded();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:'.expo/password-reset-form.png',fullPage:true});
    await context.setOffline(true);await page.getByRole('button',{name:'Save new password'}).click();
    await page.getByText(/We could not confirm the change/).waitFor();await context.setOffline(false);
    const before=puts;
    let signouts = 0;
    await page.route('**/auth/v1/logout?scope=global', async route => {
      signouts++;
      if (signouts === 1) return route.fulfill({status:503, json:{message:'Temporarily unavailable'}});
      if (signouts === 2) return route.fulfill({status:401, json:{code:'bad_jwt'}});
      if (signouts === 3) {
        const response = await route.fetch();
        assert.ok(response.ok(), 'Auth accepted the real logout');
        return route.abort();
      }
      return route.continue();
    });
    await page.getByRole('button',{name:'Save new password'}).evaluate(button=>{button.click();button.click();});
    const retry = page.getByRole('button', {name:'Retry sign-out'});
    const pending = page.getByText(/Keep this page open and retry sign-out/);
    await pending.waitFor();
    assert.ok(await page.locator('#form').isHidden());
    assert.equal(await page.locator('#password').inputValue(), '');
    assert.ok(await page.getByRole('heading',{name:'Password updated'}).isHidden());
    assert.equal(recoverySessionCount(), '1');
    const renewal = await original.auth.refreshSession();
    assert.ok(renewal.error && !renewal.data.session, 'The previously signed-in device must sign in again on renewal');
    assert.ok(['refresh_token_not_found','refresh_token_already_used','session_not_found'].includes(renewal.error.code),
      'Auth rejected the previous device credential');
    await retry.click();
    await pending.waitFor();
    assert.equal(signouts, 2);
    assert.equal(recoverySessionCount(), '1', 'A generic authorization error does not confirm revocation');
    await retry.evaluate(button=>{button.click();button.click();});
    await pending.waitFor();
    assert.equal(signouts, 3);
    assert.equal(recoverySessionCount(), '0', 'Auth retired the session even though the response was lost');
    await retry.click();
    await page.getByRole('heading',{name:'Password updated'}).waitFor();
    assert.ok(await retry.isHidden());
    assert.equal(signouts, 4);
    assert.equal(puts-before,1,'Duplicate submissions are ignored');
    assert.ok((await fresh().auth.signInWithPassword(user)).error,'Old password no longer works');
    assert.equal((await fresh().auth.signInWithPassword({...user,password:newPassword})).error,null,'A fresh phone signs in with the new password');
    assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
    assert.equal(await page.locator('#password').inputValue(),'');
    assert.deepEqual(errors,[]);
    await page.screenshot({path:'.expo/password-reset-success.png',fullPage:true});
    console.log('PASS real recovery email, validation, single password update, interrupted sign-out, retry after retirement and prior-device renewal. Local access-token lifetime in seconds:', accessLifetime);
    await page.reload();await page.getByLabel('Reset code',{exact:true}).waitFor();assert.ok(await page.locator('#form').isHidden());
    const replay=await context.newPage();await replay.goto(link);await checkResetAlert(replay, 'link');
    assert.equal(replay.url(),target);assert.ok(await replay.locator('#form').isHidden());
    console.log('PASS refresh/replayed links cannot reopen the recovery form or retain a browser session');
    const expired=await student(),expiredLink=await resetLink(expired);
    localSql(`update auth.users set recovery_sent_at=now()-interval '2 hours' where email='${expired.email}';`);
    await replay.goto(expiredLink);await checkResetAlert(replay, 'link');
    assert.ok(await replay.locator('#form').isHidden());assert.equal((await fresh().auth.signInWithPassword(expired)).error,null);
    const invalid=await context.newPage();await invalid.goto(target+'#access_token=invalid&type=recovery&refresh_token=never-store');
    await checkResetAlert(invalid, 'link');
    for (const suffix of ['#access_token=invalid&type=signup', '?error_code=otp_expired', '#error_description=invalid', '#recovery_hash=']) {
      await invalid.goto(target + suffix);
      await checkResetAlert(invalid, 'link');
    }
    console.log('PASS expired, invalid and non-recovery links fail safely without changing the password');
    const lost=await student(),lostLink=await resetLink(lost),lostPassword=randomBytes(24).toString('hex');
    const lostPage=await context.newPage();await lostPage.goto(lostLink);await lostPage.getByLabel('New password',{exact:true}).waitFor();
    let interrupted=false;await lostPage.route('**/auth/v1/user',async route=>{
      if(route.request().method()==='PUT'&&!interrupted){interrupted=true;await route.fetch();await route.abort();}else await route.continue();
    });
    await fill(lostPage,lostPassword);await lostPage.getByRole('button',{name:'Save new password'}).click();
    await lostPage.getByText(/We could not confirm the change/).waitFor();
    assert.equal((await fresh().auth.signInWithPassword({...lost,password:lostPassword})).error,null);
    await lostPage.getByRole('button',{name:'Save new password'}).click();await lostPage.getByText(/Choose a different password/).waitFor();
    console.log('PASS a lost response explains recovery accurately and preserves the successfully changed password');
    const normal = await student();
    const cleanPage = await context.newPage();
    // Previously sent emails carried their recovery proof in the fragment.
    const issued = new URL(await resetLink(normal));
    assert.equal(issued.searchParams.get('type'), 'recovery');
    const hash = issued.searchParams.get('token');
    assert.ok(hash);
    const protectedLink = target + '#recovery_hash=' + encodeURIComponent(hash);
    const firstVisit = await browser.newPage();
    let automaticRequests = 0;
    firstVisit.on('request', req => { if (req.url().startsWith(url + '/auth/v1/')) automaticRequests++; });
    await firstVisit.goto(protectedLink);
    await firstVisit.getByRole('button', { name: 'Continue to password reset' }).waitFor();
    assert.equal(firstVisit.url(), target);
    assert.equal(automaticRequests, 0);
    await firstVisit.close();
    await cleanPage.goto(protectedLink);
    let exchanges = 0;
    cleanPage.on('request', req => {
      if (req.url() === url + '/auth/v1/verify' && req.method() === 'POST') exchanges++;
    });
    await cleanPage.getByRole('button', {name:'Continue to password reset'}).evaluate(button => { button.click(); button.click(); });
    const resetPassword = randomBytes(24).toString('hex');
    await fill(cleanPage, resetPassword);
    assert.equal(exchanges, 1);
    await cleanPage.getByRole('button', {name:'Save new password'}).click();
    await cleanPage.getByRole('heading', {name:'Password updated'}).waitFor();
    assert.ok(await cleanPage.locator('#retry-signout').isHidden());
    assert.equal(localSql(`select count(*) from auth.sessions s join auth.users u on s.user_id = u.id where u.email = '${normal.email}';`), '0');
    assert.equal((await fresh().auth.signInWithPassword({...normal, password:resetPassword})).error, null);
    await cleanPage.goto(protectedLink);
    await cleanPage.getByRole('button', {name:'Continue to password reset'}).click();
    await checkResetAlert(cleanPage, 'link');
    console.log('PASS opening the email page preserves the link until confirmation; password reset retires the session and a used link is rejected');
    const codeUser = await student();
    assert.equal(await recoveryExports.sendPasswordRecoveryEmail(codeUser.email), null);
    const message = await readMailHtml(codeUser.email, emails);
    const code = message.match(/<strong>(\d{6,10})<\/strong>/)?.[1];
    assert.ok(code, 'Local Auth sent a one-time recovery code in the Preview email template');
    const address = message.match(/href="([^"]+)"/)?.[1];
    assert.equal(address, 'https://clu--account.expo.app/udbijakeasbvoycjyghe/reset-password.html');
    const codePage = await browser.newPage({ viewport: { width: 320, height: 480 } });
    let attempts = 0;
    codePage.on('request', req => { if (req.url() === url + '/auth/v1/verify') attempts++; });
    await codePage.goto(target);
    await codePage.reload();
    const emailField = codePage.getByLabel('Account email');
    const codeField = codePage.getByLabel('Reset code');
    const verifyButton = codePage.getByRole('button', {name:'Verify code'});
    await emailField.fill(codeUser.email);
    assert.equal(attempts, 0, 'Opening the reset page twice does not redeem the code');
    await codeField.fill((code[0] === '0' ? '1' : '0') + code.slice(1));
    await verifyButton.click();
    await checkResetAlert(codePage, 'code');
    assert.equal(await emailField.inputValue(), codeUser.email);
    await codeField.fill(code);
    await verifyButton.click();
    const changed = randomBytes(24).toString('hex');
    await fill(codePage, changed);
    assert.ok(await codePage.locator('#reset-alert').isHidden());
    assert.equal(attempts, 2);
    await codePage.getByRole('button', {name:'Save new password'}).click();
    await codePage.getByRole('heading', {name:'Password updated'}).waitFor();
    assert.equal((await fresh().auth.signInWithPassword({...codeUser, password:changed})).error, null);
    await codePage.reload();
    await emailField.fill(codeUser.email);
    await codeField.fill(code);
    await verifyButton.click();
    await checkResetAlert(codePage, 'code');
    console.log('PASS separate browser resets with the emailed code, recovers from a typo, signs in and rejects reuse');
    const weekOld = await student();
    assert.equal(await recoveryExports.sendPasswordRecoveryEmail(weekOld.email), null);
    const oldCode = (await readMailHtml(weekOld.email, emails)).match(/<strong>(\d{6,10})<\/strong>/)?.[1];
    assert.ok(oldCode);
    localSql(`update auth.users set recovery_sent_at=now()-interval '7 days' where email='${weekOld.email}';`);
    await codePage.reload();
    await emailField.fill(weekOld.email);
    await codeField.fill(oldCode);
    await verifyButton.click();
    await checkResetAlert(codePage, 'code');
    assert.equal((await fresh().auth.signInWithPassword(weekOld)).error, null);
    console.log('PASS a week-old code displays a visible expiry warning and leaves the password unchanged');
  } finally {if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));cleanupStudentFixtures(fixtures);await cleanupMail(emails);}
}
main().catch(error=>{console.error(error);process.exitCode=1});

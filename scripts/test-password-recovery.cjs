/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const sdk = require('@supabase/supabase-js');
const { recoveryHtml } = require('./build-password-recovery-site.cjs');

function checkPreviewHelp() {
  const preview = 'udbijakeasbvoycjyghe';
  const other = 'ayisjsajufjkebvbzpdr';
  const aliasPolicy = `default-src 'none'; connect-src https://${preview}.supabase.co https://${other}.supabase.co; form-action 'none'`;
  const render = (directory, project) => recoveryHtml({ directory, url: `https://${project}.supabase.co` }, aliasPolicy);
  const html = render(preview, preview);
  assert.ok(html.includes(`connect-src https://${preview}.supabase.co;`));
  assert.ok(!html.includes(other));
  const challenge = html.match(/<form id="authenticator-form" method="post" hidden>([\s\S]*?)<\/form>/)?.[1];
  assert.ok(challenge, 'Help belongs inside the initially hidden authenticator challenge');
  const help = challenge.match(/<details\b[^>]*>([\s\S]*?)<\/details>/)?.[1];
  assert.ok(help);
  assert.match(help, /need an authenticator code to change your password/);
  assert.match(help, /Profile → Two-step verification → Add backup email/);
  assert.match(help, /At the two-step prompt, choose <strong>Use my backup email<\/strong>.*separate verified SFU email.*temporary access to Clu only/);
  assert.doesNotMatch(help, /backup authenticator/i);
  assert.match(help, /support@joinclu\.app/);
  assert.match(help, /Never share passwords, codes or setup keys/);
  assert.doesNotMatch(help, /<(?:input|button|script|form)\b/i);
  const link = '<a href="https://clu--pilot.expo.app/" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">';
  assert.ok(help.includes(link));
  assert.deepEqual(html.match(/<a\b[^>]*>/gi), [link], 'Only a fixed, isolated link may leave this page');
  assert.match(html, /<form id="form" hidden novalidate>/);
  for (const page of [render(other, other), render(other, preview), render(preview, other)]) {
    assert.match(page, /Lost your authenticator\? Contact support@joinclu\.app/);
    assert.doesNotMatch(page, /clu--pilot|verified SFU email|backup email|__AUTHENTICATOR_HELP__/);
  }
  console.log('PASS only the Preview authenticator challenge links to Clu without forwarding reset credentials');
}

function loadRecovery(url, requests, clients) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/lib/passwordRecovery.ts'),'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  vm.runInNewContext(code, {exports,URL,require(name) {
    if(name==='@/lib/env') return {env:{supabaseUrl:url,supabasePublishableKey:'test-public-key'}};
    assert.equal(name,'@supabase/supabase-js');
    return {createClient:(url,key,options)=>{
      assert.equal(options.auth.flowType,'implicit');
      assert.equal(options.auth.persistSession,false);
      assert.equal(options.auth.autoRefreshToken,false);
      assert.equal(options.auth.detectSessionInUrl,false);
      const client=sdk.createClient(url,key,{...options,global:{fetch:async (input,init)=>{
        requests.push({url:String(input),body:JSON.parse(init.body)});
        return Response.json({});
      }}}); clients.push(client);return client;
    }};
  }});
  return exports.sendPasswordRecoveryEmail;
}
(async()=>{
  checkPreviewHelp();
  const legacy = fs.readFileSync(path.join(__dirname,'../src/app/auth/reset-password.tsx'),'utf8');
  // The route imports only the email request screen, regardless of the active account.
  const target = {};
  const requestForm = () => {};
  const compiled = ts.transpileModule(legacy, {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
  vm.runInNewContext(compiled, { exports:target, require(name) {
    assert.equal(name, '../(auth)/forgot-password');
    return { __esModule:true, default:requestForm };
  } });
  assert.equal(target.default, requestForm);
  for(const url of ['https://udbijakeasbvoycjyghe.supabase.co','https://ayisjsajufjkebvbzpdr.supabase.co','http://127.0.0.1:54421']) {
    const requests=[],clients=[]; const send=loadRecovery(url,requests,clients);
    assert.equal(await send('student@example.test'),null);
    assert.equal(requests.length,1);
    const request=requests[0]; assert.equal(request.body.email,'student@example.test');
    assert.ok(request.body.code_challenge == null,'No requesting-device verifier may be required');
    const redirect=new URL(request.url).searchParams.get('redirect_to');
    assert.equal(redirect,url.startsWith('http:')?'http://127.0.0.1:54731/reset-password.html':`https://clu--account.expo.app/${new URL(url).hostname.split('.')[0]}/reset-password.html`);
    assert.equal((await clients[0].auth.getSession()).data.session,null);
  }
  console.log('PASS installed Auth SDK sends browser recovery links without PKCE or persisted sessions for all environments');
  const page=fs.readFileSync(path.join(__dirname,'../web/password-recovery/recovery.js'),'utf8');
  assert.ok(page.indexOf('history.replaceState') < page.indexOf('fetch('));
  assert.ok(!/localStorage|sessionStorage|console\./.test(page));
  const app=fs.readFileSync(path.join(__dirname,'../src/lib/supabase.ts'),'utf8');
  assert.match(app,/flowType: "pkce"/);
  console.log('PASS recovery credentials stay out of storage/logs and the main app retains PKCE');
  console.log('Password recovery: 3 groups passed.');
})().catch(error=>{console.error(error);process.exitCode=1});

/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const id = n => `d1a00000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const plain = value => JSON.parse(JSON.stringify(value));
function load(file, modules, extra = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, { exports, require: name => { assert.ok(name in modules, name); return modules[name]; }, ...extra });
  return exports;
}
const reports = load('src/lib/safetyReports.ts', { './offers': {}, './supabase': {} });
let response, failure, calls = [];
const moderation = { decisionValidation: reason => reason.trim().length < 10 || reason.trim().length > 2000,
  moderationAccessLost: e => e.code === '42501', moderationCode: e => e.code,
  moderationRpc: async (...args) => { calls.push(plain(args)); if (failure) throw Object.assign(Error('offline'), { code: failure }); return response; } };
const enforcement = load('src/lib/moderationEnforcement.ts', { './moderation': moderation, './safetyReports': reports });
const entries = new Map();
let diskFailure = false, serial = 800;
const storage = { getItem: async k => entries.get(k) ?? null, setItem: async (k,v) => { if (diskFailure) throw Error('disk'); entries.set(k,v); }, removeItem: async k => entries.delete(k) };
function loadDraft(contract) {
  return load('src/lib/moderationEnforcementDraft.ts', { './moderation': moderation, './moderationEnforcement': contract,
    './safetyReports': reports, './env': { env: { supabaseUrl: 'https://test.invalid' } }, './privateDrafts': { privateDrafts: { forAccount: () => storage } } },
    { globalThis: { crypto: { randomUUID: () => id(++serial) } } });
}
const draft = loadDraft(enforcement);
const api = load('src/lib/directModeration.ts', { './moderation': moderation, './moderationEnforcement': enforcement,
  './moderationEnforcementDraft': draft, './env': { env: { supabaseUrl: 'https://test.invalid' } }, './safetyReports': reports });
const stamp = '2026-11-14T12:00:00Z';
const attempt = { reportId: id(2), operationId: id(4), expectedVersion: 0, kind: 'remove_request', reason: 'The request violates our rules.', reviewUpdatedAt: stamp };
const receipt = { action_id: id(9), kind: 'remove_request', warning_count: 0, automatic_suspension: false, suspended_until: null };
let checks=0;
async function test(name, fn) { failure=null; calls=[]; entries.clear(); diskFailure=false; await fn(); console.log('PASS '+name); checks++; }
(async()=>{
  await test('only confirmed admins see the directory and direct navigation requires the admin gate', async()=>{
    const React = { createElement: (type, props, ...children) => ({type, props, children}),
      useState: initial=>[initial,()=>{}] };
    let access = { status: 'checking', role: null };
    const paths = [];
    const ui = {
      react: React,
      'react-native': { StyleSheet: {create: styles=>styles}, Text: 'Text', View: 'View' },
      'expo-router': {useRouter: ()=>({push: path=>paths.push(path)})},
    };
    const menu = load('src/components/ModerationEntry.tsx', {
      ...ui, '@expo/vector-icons': {Ionicons:'Icon'}, './ProfileActionRow':'Row',
      '../lib/useModerationAccess': {useModerationAccess:()=>access},
    }).default;
    const entry = ()=>menu({userId:id(1)})?.children.find(item=>item?.props?.label==='Student profiles');
    for (const status of ['checking','denied','hidden','unavailable']) {
      access={status,role:null};assert.equal(entry(),undefined);
    }
    access={status:'allowed',role:'moderator'};assert.equal(entry(),undefined);
    access={status:'allowed',role:'admin'};entry().props.onPress();
    assert.deepEqual(paths,['/moderation/students']);
    const route = load('src/app/moderation/students.tsx', {
      '../../lib/serverClock': { serverNow: Date.now },
      ...ui, '../../context/AuthContext':{useAuth:()=>({user:{id:id(1)}})},
      '../../components/ModerationRegion':'Region', '../../components/ModerationShell':{ModerationGate:'Gate', ModerationFrame:'Frame'},
      '../../lib/moderation':moderation, '../../lib/directModeration':api,
    }).default();
    const account=route.children[0];
    assert.equal(account.props.key,id(1));
    const gate=account.type(account.props);
    assert.equal(gate.type,'Gate');assert.equal(gate.props.adminOnly,true);assert.equal(gate.props.userId,id(1));
    assert.equal(calls.length,0);
  });
  await test('Back preserves the account search and cursor but reloads student rows after access is rechecked', async()=>{
    const state=[],reads=[];
    let i=0,accountId=id(1),offline=false;
    const React={
      createElement: (type,props,...children)=>({type,props,children}),
      useState(initial){const index=i++; if (!(index in state)) state[index]=initial;
        return [state[index],v=>{state[index]=v;}];},
      useRef:()=>({current:null}),useEffect:effect=>effect(),
    };
    const route=load('src/app/moderation/students.tsx', {
      '../../lib/serverClock': { serverNow: Date.now },
      react:React, 'react-native':{StyleSheet:{create:s=>s}}, 'expo-router':{useRouter:()=>({})},
      '../../context/AuthContext':{useAuth:()=>({user:{id:accountId}})},
      '../../components/ModerationRegion':'Region',
      '../../components/ModerationShell':{ModerationGate:'Gate', ModerationFrame:'Frame', moderationStyles:{}},
      '../../lib/moderation':moderation, '../../lib/directModeration':{...api,
        listAdminStudents:async(...args)=>{reads.push(args);if(offline)throw Error('offline');
          return [{profileId:id(3),displayName:'Private row'}];}},
    }).default;
    const renderGate=()=>{i=0; const account=route().children[0];return account.type(account.props);};
    const allow=()=>renderGate().children[0](()=>{});
    let child=allow();
    child.props.setQuery('Alex');
    child.props.setPage({search:'Alex',cursors:[id(2)]});
    child=allow(); child.type(child.props); await new Promise(setImmediate);
    assert.deepEqual(reads,[[id(1),'Alex',id(2)]]);
    // Blurring unmounts the child. The two account hooks remain above the gate.
    state.length=2;
    assert.doesNotMatch(JSON.stringify(state),/Private row/);
    assert.equal(renderGate().type,'Gate');
    assert.equal(reads.length,1);
    child=allow();assert.equal(child.props.query,'Alex');child.type(child.props);
    assert.deepEqual(reads[1],[id(1),'Alex',id(2)]);
    await new Promise(setImmediate);
    state.length=2;offline=true;
    child=allow();child.type(child.props);await new Promise(setImmediate);
    child=allow();const failed=child.type(child.props);
    const paging=failed.children[1].children.at(-1).children;
    assert.equal(paging[0].props.title,'Previous');
    assert.ok(!paging[1]);
    paging[0].props.onPress();
    assert.equal(allow().props.page.cursors.length,0);
    accountId=id(4);
    assert.equal(route().children[0].props.key,id(4));
  });
  await test('admin student directory uses a bounded cursor and accepts only summary fields',async()=>{
    const row={profile_id:id(3),display_name:'Hidden student',major:'Biology',is_discoverable:false,
      warning_count:1,suspended_until:null,email:'hidden@example.test',avatar_path:'private'};
    response=[row];
    const page=await api.listAdminStudents(id(1),'  Hidden  ',id(2));
    assert.deepEqual(calls[0],[id(1),'list_admin_student_profiles',{p_search:'Hidden',p_after_id:id(2)}]);
    assert.deepEqual(plain(page),[{profileId:id(3),displayName:'Hidden student',major:'Biology',
      isDiscoverable:false,warningCount:1,suspendedUntil:null}]);
    await assert.rejects(api.listAdminStudents(id(1),'x'.repeat(81)));
    await assert.rejects(api.listAdminStudents(id(1),'','bad-id'));
    assert.equal(calls.length,1);
    for(const rows of [[row,row],[{...row,profile_id:id(1)}],[{...row,is_discoverable:'false'}],
      Array.from({length:21},(_,n)=>({...row,profile_id:id(3+n)}))]){
      response=rows;
      await assert.rejects(api.listAdminStudents(id(1),''));
    }
    response=[row];await assert.rejects(api.listAdminStudents(id(1),'',id(3)));
    response=[{...row,profile_id:id(2),display_name:'\u00a0'},row];
    assert.deepEqual(plain((await api.listAdminStudents(id(1),'')).map(r=>r.displayName)),
      ['Unnamed student','Hidden student']);
  });
  await test('student review is separate from ordinary profile access and rejects unrelated photos',async()=>{
    response={label:'Hidden student',updated_at:stamp,warning_count:1,suspended_until:null,
      is_discoverable:false,is_sfu_verified:true,avatar_path:id(2)+'/photo.jpg',
      evidence:{display_name:'Hidden student',major:'Biology',year_of_study:2,bio:'Climbing',interests:'Art, coding',
        instagram:'public_handle',email:'hidden@example.test',message:'private'}};
    const context=await api.getDirectContext(id(1),'student',id(2));
    assert.deepEqual(calls[0],[id(1),'get_admin_student_profile',{p_profile_id:id(2)}]);
    assert.deepEqual(plain(context.student),{isDiscoverable:false,isSfuVerified:true,avatarPath:id(2)+'/photo.jpg'});
    assert.deepEqual(plain(context.evidence.map(field=>field.value)),['Biology','2','Climbing','Art, coding','public_handle']);
    assert.equal(context.evidence.find(field => field.label === 'About me').value, 'Climbing');
    assert.equal((await api.getDirectContext(id(1),'student',id(2).toUpperCase())).student.avatarPath,id(2)+'/photo.jpg');
    assert.equal(calls.at(-1)[2].p_profile_id,id(2));
    response.label=response.evidence.display_name='\u00a0';
    assert.equal((await api.getDirectContext(id(1),'student',id(2))).label,'Unnamed student');
    response.avatar_path=id(8)+'/photo.jpg';
    await assert.rejects(api.getDirectContext(id(1),'student',id(2)));
    await assert.rejects(api.getDirectContext(id(1),'student',id(2).toUpperCase()));
    response.avatar_path=null;response.is_sfu_verified=undefined;
    await assert.rejects(api.getDirectContext(id(1),'student',id(2)));
  });
  await test('review context includes ratings but strips author and private identities',async()=>{
    response={label:'CMPT 120',updated_at:stamp,warning_count:2,suspended_until:null,subject_id:id(7),evidence:{course_code:'CMPT 120',difficulty:4,workload:5,comment:'Review text',author_id:id(7)}};
    const result=await api.getDirectContext(id(1),'course_review',id(2));
    assert.equal(JSON.stringify(result).includes(id(7)),false);assert.ok(result.evidence.some(item=>item.label==='Workload / 5'&&item.value==='5'));
  });
  await test('untrusted context and routes are rejected before use',async()=>{
    await assert.rejects(api.getDirectContext(id(1),'message',id(2)));assert.equal(calls.length,0);
    response={label:'Target',updated_at:'bad',warning_count:0,suspended_until:null,evidence:{}};
    await assert.rejects(api.getDirectContext(id(1),'request',id(2)));
  });
  await test('only matching actions with content timestamp and explanation are dispatched',async()=>{
    for(const value of [{...attempt,reviewUpdatedAt:null},{...attempt,reason:'tiny'},{...attempt,kind:'remove_review'}]) await assert.rejects(api.takeDirectAction(id(1),'request',value));
    assert.equal(calls.length,0);response={...receipt,subject_id:id(7)};
    assert.deepEqual(plain(await api.takeDirectAction(id(1),'request',attempt)),receipt);
    assert.equal(calls[0][2].p_updated_at,stamp);assert.equal(calls[0][2].p_target_id,id(2));
    assert.equal('p_expected_warning_count' in calls[0][2],false);
  });
  await test('a direct warning retries the count the admin confirmed across restarts',async()=>{
    const a=api.createDirectAction(id(1),'student',id(2));await a.restore();
    failure='network';await a.submit({...attempt,kind:'warn',expectedVersion:1});a.dispose();
    assert.equal(calls[0][2].p_expected_warning_count,1);
    const b=api.createDirectAction(id(1),'student',id(2));await b.restore();
    failure='PT409';await b.submit({...attempt,kind:'warn',expectedVersion:2});
    assert.deepEqual(calls[1],calls[0]);assert.equal(b.getState().conflict,true);
    assert.equal(await b.clearConflict(),true);assert.equal(entries.size,0);
  });
  await test('a compatible client can retry the exact short-note action after a legacy restore fails', async () => {
    // Before v30 the same draft format used the ten-character minimum for every action.
    const legacy = loadDraft({ ...enforcement, normalizeEnforcement(value) {
      if (moderation.decisionValidation(value.reason)) throw Error('Invalid saved action.');
      return enforcement.normalizeEnforcement(value);
    } });
    for (const direct of [true, false]) {
      for (const [kind, reason] of [['warn', 'X'], ['suspend_7_days', '123456789']]) {
        const open = () => direct ? api.createDirectAction(id(1), 'student', id(2))
          : draft.createModerationEnforcement(id(1), id(2));
        const before = calls.length;
        const first = open();
        await first.restore();
        failure = 'network';
        await first.submit({ kind, reason, reviewUpdatedAt: direct ? stamp : null, expectedVersion: 1,
          ...(!direct && kind === 'warn' ? { expectedWarningCount: 2 } : {}) });
        first.dispose();
        const saved = [...entries];
        assert.equal(saved.length, 1);
        assert.equal(calls.length, before + 1);
        const older = legacy.createModerationEnforcement(id(1), id(2),
          direct ? { namespace: 'https://test.invalid/direct/student' } : {});
        await older.restore();
        assert.equal(older.getState().ready, false);
        assert.match(older.getState().error, /Unable to restore/);
        assert.equal(await older.clearConflict(), false);
        older.dispose();
        assert.deepEqual([...entries], saved);
        assert.equal(calls.length, before + 1);

        const updated = open();
        await updated.restore();
        assert.equal(updated.getState().pending.reason, reason);
        failure = null;
        response = { ...receipt, kind };
        await updated.submit();
        assert.equal(calls.length, before + 2);
        assert.deepEqual(calls[before + 1], calls[before]);
        assert.equal(updated.getState().receipt.action_id, receipt.action_id);
        assert.equal(entries.size, 0);
        updated.dispose();
      }
    }
  });
  await test('malformed action receipts cannot be mistaken for success',async()=>{
    response={...receipt,kind:'warn'};await assert.rejects(api.takeDirectAction(id(1),'request',attempt));
    response={...receipt,warning_count:-1};await assert.rejects(api.takeDirectAction(id(1),'request',attempt));
  });
  await test('lost response is retried after restart with exact operation and content version',async()=>{
    failure='network';const a=api.createDirectAction(id(1),'request',id(2));await a.restore();await a.submit(attempt);a.dispose();
    const b=api.createDirectAction(id(1),'request',id(2));await b.restore();assert.equal(b.getState().pending.kind,'remove_request');
    failure=null;response=receipt;await b.submit({...attempt,reason:'Changed reason must not be sent.'});
    assert.deepEqual(calls[0],calls[1]);assert.equal(b.getState().receipt.kind,'remove_request');assert.equal(entries.size,0);
  });
  await test('pending actions stay isolated by account and target type',async()=>{
    failure='network';const a=api.createDirectAction(id(1),'request',id(2));await a.restore();await a.submit(attempt);
    for(const b of [api.createDirectAction(id(3),'request',id(2)),api.createDirectAction(id(1),'course_review',id(2))]){await b.restore();assert.equal(b.getState().pending,null);}
  });
  await test('no action is sent if durable save fails, double taps submit once',async()=>{
    const a=api.createDirectAction(id(1),'request',id(2));await a.restore();diskFailure=true;await a.submit(attempt);assert.equal(calls.length,0);
    diskFailure=false;response=receipt;await Promise.all([a.submit(attempt),a.submit(attempt)]);assert.equal(calls.length,1);
  });
  await test('definitive stale-content conflict permits reload, ambiguous failure does not',async()=>{
    const a=api.createDirectAction(id(1),'request',id(2));await a.restore();failure='network';await a.submit(attempt);assert.equal(await a.clearConflict(),false);
    failure='PT409';await a.submit();assert.equal(await a.clearConflict(),true);assert.equal(entries.size,0);
  });
  await test('revoked role stops dispatch and retains exact attempt',async()=>{
    const a=api.createDirectAction(id(1),'request',id(2));await a.restore();failure='42501';await a.submit(attempt);await a.submit();
    assert.equal(calls.length,1);assert.equal(a.getState().accessLost,true);assert.equal(entries.size,1);
  });
  await test('entry hook hides non-admins and rejects retained handlers after revocation/background',async()=>{
    let access={status:'allowed',role:'admin'};const navigations=[];const ref={current:false};const appState={currentState:'active'};
    const hook=load('src/lib/useDirectAdmin.ts',{'react':{useRef:()=>ref},'react-native':{AppState:appState},'expo-router':{useRouter:()=>({push:v=>navigations.push(v)})},'./useModerationAccess':{useModerationAccess:()=>access}});
    const a=hook.useDirectAdmin(id(1));assert.equal(a.allowed,true);a.open('request',id(2));assert.equal(navigations.length,1);
    appState.currentState='background';a.open('request',id(2));assert.equal(navigations.length,1);appState.currentState='active';
    access={status:'allowed',role:'moderator'};assert.equal(hook.useDirectAdmin(id(1)).allowed,false);a.open('request',id(2));assert.equal(navigations.length,1);
  });
  console.log(`Direct moderation client checks passed: ${checks}`);
})().catch(e=>{console.error(e);process.exitCode=1;});

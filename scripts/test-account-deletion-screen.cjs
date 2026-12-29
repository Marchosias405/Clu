/* global __dirname */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const text=n=>n==null||typeof n==='boolean'?'':typeof n!=='object'?String(n):Array.isArray(n)?n.map(text).join(''):text(n.props?.children);
const nodes=n=>!n||typeof n!=='object'?[]:Array.isArray(n)?n.flatMap(nodes):[n,...nodes(n.props?.children)];
function harness(restored=null, options={}) {
 const slots=[],effects=[];let cursor=0,tree;const calls=[];const receipt={id:'fixture-operation',secret:'fixture-secret',userId:'fixture-user'};
 const state={stored:restored,finish:'pending',blocked:false,readError:!!options.readError,clearError:false};let dismissals=0,reads=0;
 const renderedComponents=new Set();
 const React={createElement:(type,props,...children)=>renderedComponents.has(type)?type({...props,children}):({type,props:{...props,children}}),
  createContext:()=>({Provider:'Provider'}),useContext:()=>()=>{},
  useState(initial){const i=cursor++;if(!(i in slots))slots[i]=initial;return[slots[i],v=>{slots[i]=typeof v==='function'?v(slots[i]):v;}];},
  useRef(initial){const i=cursor++;if(!(i in slots))slots[i]={current:initial};return slots[i];},
  useEffect(fn,deps){const i=cursor++,old=slots[i];if(!old||deps.some((v,j)=>v!==old.deps[j])){
    const next=slots[i]={deps};effects.push(()=>{old?.cleanup?.();next.cleanup=fn();});
  }},
 };
 const mocks={'../lib/serverClock':{serverNow: Date.now},'@/components/LoadingState':require('./loading-test-mock.cjs'),react:React,'@expo/vector-icons':{Ionicons:'Icon'},'react-native':{StyleSheet:{create:s=>s},Pressable:'Pressable',Keyboard:{dismiss:()=>{dismissals++;}},ActivityIndicator:'Spinner',KeyboardAvoidingView:'Keyboard',Platform:{OS:'android'},Modal:'Modal',ScrollView:'Scroll',Text:'Text',TextInput:'Input',View:'View'},
  'react-native-safe-area-context':{useSafeAreaInsets:()=>({top:24,bottom:24})},
  '../lib/supabase':{reconcileDeletedSession:async id=>{
   if (!options.signedOut && id === (options.otherUser?'other-user':'fixture-user')) calls.push('signout');
  }},
  './AuthContext':{useAuth:()=>({retrySessionRestore:async()=>{},draftSessionId:options.session,user:options.signedOut?null:{id:options.otherUser?'other-user':'fixture-user',email:'fixture@example.test',app_metadata:{providers:options.providers},factors:options.factors},signOut:async()=>{calls.push('signout');return null;}})},
  '../lib/mfa':{verifiedTotpFactors:user=>user?.factors?.filter(f=>f.status==='verified'&&f.factor_type==='totp')??[]},
  '../lib/deletionVerification':{completeDeletionPopup:()=>{},providerNames:{google:'Google',discord:'Discord'},
   deletionProviders:()=>options.providers?.filter(p=>p!=='email')??[],
   verifyDeletionProvider:async(user,provider)=>{
    calls.push('verify:'+provider);
    if(options.wait)await options.wait;
    if(options.cancel)throw Error('Verification cancelled.');
    return {provider,factors:options.freshFactors??[],expiresAt:Date.now()+300000,dispose(){calls.push('dispose');}};
   }},
  '../components/ModerationShell':{ModerationButton:'Button',moderationStyles:{}},
  '../lib/accountDeletion':{readDeletionReceipt:async()=>{reads++;if(state.readError)throw Error('storage unavailable');return state.stored;},
   clearDeletionReceipt:async value=>{
    calls.push('clear');if(state.clearError)throw Error('storage unavailable');
    if(JSON.stringify(state.stored)!==JSON.stringify(value))return false;
    state.stored=null;return true;
   },
   clearDeletedAccountDrafts:async id=>{calls.push('drafts:'+id);},
   confirmAccountDeletion:async(id,email,password,existing,saved,rejected,current,totp)=>{calls.push('confirm');state.totp=totp;if(state.blocked)throw Error('Finish or cancel accepted jobs before deleting your account.');state.stored=receipt;saved(receipt);return receipt;},
   finishAccountDeletion:async value=>{calls.push('finish');state.lastChecked=value;return state.finish;},
  },
 };
 const exports={};const code=ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../src/context/AccountDeletionProvider.tsx'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.React,esModuleInterop:true}}).outputText;
 function requireModule(n){
  if(n.endsWith('/ProfileActionRow')&&!(n in mocks)){
   const row={};const rowCode=ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../src/components/ProfileActionRow.tsx'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.React,esModuleInterop:true}}).outputText;
   vm.runInNewContext(rowCode,{exports:row,require:requireModule});mocks[n]=row;renderedComponents.add(row.default);
  }
  assert.ok(n in mocks,n);return mocks[n];
 }
 vm.runInNewContext(code,{exports,Error,require:requireModule,setTimeout(fn){state.expire=fn;return 1;},clearTimeout(){state.expire=null;}});
 function render(){cursor=0;tree=exports.AccountDeletionProvider({children:'Normal app'});while(effects.length)effects.shift()();}
 function button(title){return nodes(tree).find(n=>n.type==='Button'&&n.props.title===title);}
 function press(title){const b=button(title);assert.ok(b,title);if(!b.props.disabled)b.props.onPress();render();}
 function fill(label,value){const input=nodes(tree).find(n=>n.type==='Input'&&n.props.accessibilityLabel===label);assert.ok(input,label);input.props.onChangeText(value);render();}
 async function settle(){for(let i=0;i<5;i++){await new Promise(setImmediate);render();}}
 // Follow a unique fixture value while its input is unmounted, without hard-coding hook order.
 function watchStoredValue(value){
   const index=slots.indexOf(value);
   assert.ok(index>=0 && index===slots.lastIndexOf(value),'Expected one matching state slot');
   return ()=>slots[index];
 }
 render();return{state,calls,button,press,fill,settle,watchStoredValue,reads:()=>reads,dismissals:()=>dismissals,open(){tree.props.value();render();},text:()=>text(tree),tree:()=>tree,receipt};
}
(async()=>{
 for (const back of ['hardware', 'button']) {
   const preview=harness();await preview.settle();preview.open();
   assert.equal(preview.tree().props.children[0],'Normal app','Keep the original navigator in place behind the modal');
   preview.fill('Account password','temporary');preview.fill('Type DELETE to confirm','DELETE');
   if(back==='hardware') {
     nodes(preview.tree()).find(n=>n.type==='Modal').props.onRequestClose();
     await preview.settle();
   } else preview.press('Keep my account');
   assert.equal(preview.tree().props.children[0],'Normal app');
   assert.ok(!nodes(preview.tree()).some(n=>n.type==='Modal'));
   assert.deepEqual(preview.calls,[]);
   preview.open();
   assert.ok(nodes(preview.tree()).filter(n=>n.type==='Input').every(n=>n.props.value===''));
 }
 const h=harness();
 assert.equal(nodes(h.tree()).find(n=>n.type==='LoadingState')?.props.title,'Opening Clu');
 assert.doesNotMatch(h.text(),/Delete your account|Permanently delete account/);
 assert.equal(h.button('Permanently delete account'),undefined);
 assert.equal(h.calls.length,0,'Loading a saved receipt never starts deletion');
 await h.settle();assert.match(h.text(),/Normal app/);h.open();
 assert.match(h.text(),/Your remaining points are saved/);assert.match(h.text(),/Deleted student/);assert.equal(h.button('Permanently delete account').props.disabled,true);
 h.fill('Account password','not-stored');
 const password=nodes(h.tree()).find(n=>n.type==='Input'&&n.props.accessibilityLabel==='Account password');
 const confirm=nodes(h.tree()).find(n=>n.type==='Input'&&n.props.accessibilityLabel==='Type DELETE to confirm');
 let focused=0;confirm.props.ref.current={focus:()=>{focused++;}};
 password.props.onSubmitEditing();assert.equal(focused,1,'Next focuses confirmation');assert.equal(h.calls.length,0,'Next never submits deletion');
 const before=h.dismissals();confirm.props.onSubmitEditing();assert.equal(h.dismissals(),before+1,'Done dismisses the keyboard');assert.equal(h.calls.length,0,'Done never submits deletion');
 assert.equal(password.props.value,'not-stored','Moving focus preserves the password');
 h.fill('Type DELETE to confirm','delete');h.press('Permanently delete account');assert.equal(h.calls.length,0);
 h.fill('Type DELETE to confirm','DELETE');h.state.blocked=true;h.press('Permanently delete account');await h.settle();assert.match(h.text(),/Finish or cancel accepted jobs/);assert.ok(h.button('Keep my account'));assert.equal(h.calls.includes('signout'),false);
 h.state.blocked=false;h.fill('Account password','not-stored');h.fill('Type DELETE to confirm','DELETE');h.press('Permanently delete account');await h.settle();assert.match(h.text(),/Finishing account deletion/);assert.equal(h.button('Keep my account'),undefined);assert.equal(h.button('Permanently delete account'),undefined);
 assert.doesNotMatch(h.text(),/Normal app/,'Saved receipts block access');
 assert.ok(!nodes(h.tree()).some(n=>n.type==='Modal'));
 h.state.finish='complete';h.press('Check deletion status');await h.settle();assert.match(h.text(),/Account deleted/);assert.deepEqual(h.calls.slice(-3),['drafts:fixture-user','signout','clear']);h.press('Return to sign in');assert.match(h.text(),/Normal app/);
 const resumed=harness(h.receipt);await resumed.settle();assert.match(resumed.text(),/Finishing account deletion/);
 resumed.state.finish='unconfirmed';resumed.press('Check deletion status');await resumed.settle();
 assert.match(resumed.text(),/Deletion status unavailable/);assert.match(resumed.text(),/90 days after cleanup finishes/);
 assert.equal(resumed.button('Permanently delete account'),undefined);
 resumed.press('Retry confirmation');assert.ok(resumed.button('Permanently delete account').props.disabled);
 assert.deepEqual(resumed.calls,['finish'],'Retry requires fresh explicit confirmation');
 for(const options of [{signedOut:true},{otherUser:true}]) {
   const absent=harness(h.receipt,options);await absent.settle();
   absent.press('Check deletion status');await absent.settle();
   assert.ok(absent.button('Check deletion status'));assert.equal(absent.button('Remove saved receipt'),undefined);
   absent.state.finish='unconfirmed';absent.press('Check deletion status');await absent.settle();
   assert.equal(absent.button('Retry confirmation'),undefined);
   absent.state.clearError=true;absent.press('Remove saved receipt');await absent.settle();
   assert.match(absent.text(),/Unable to remove the saved receipt/);
   absent.state.clearError=false;absent.press('Remove saved receipt');await absent.settle();assert.match(absent.text(),/Normal app/);
   assert.deepEqual(absent.calls,['finish','finish','clear','clear'],'Discard clears only local receipt state');
 }
 const changing={};const switched=harness(null,changing);await switched.settle();switched.open();
 switched.fill('Account password','fixture');switched.fill('Type DELETE to confirm','DELETE');
 const storedPassword=switched.watchStoredValue('fixture');
 const storedConfirmation=switched.watchStoredValue('DELETE');
 changing.otherUser=true;await switched.settle();assert.match(switched.text(),/Normal app/);
 assert.equal(storedPassword(),'','Account switch must clear the password before reopening');
 assert.equal(storedConfirmation(),'','Account switch must clear confirmation before reopening');
 switched.open();assert.ok(switched.button('Permanently delete account').props.disabled);
 for(const label of ['Account password','Type DELETE to confirm']){
   assert.equal(nodes(switched.tree()).find(n=>n.props.accessibilityLabel===label).props.value,'');
 }
 const delayed={};const completing=harness(h.receipt,delayed);await completing.settle();
 let finish;completing.state.finish=new Promise(resolve=>{finish=resolve;});
 completing.press('Check deletion status');delayed.otherUser=true;await completing.settle();
 finish('complete');await completing.settle();assert.equal(completing.calls.includes('signout'),false);
 assert.equal(completing.state.stored,null);
 assert.doesNotMatch(completing.text(),/Account deleted/);
 // A newer operation can replace the receipt while the first status check is pending.
 const login={};const changed=harness(h.receipt,login);await changed.settle();
 let resolveStatus;changed.state.finish=new Promise(resolve=>{resolveStatus=resolve;});
 changed.press('Check deletion status');assert.equal(changed.state.lastChecked,h.receipt);
 login.otherUser=true;await changed.settle();
 const newer={id:'next-operation',secret:'next-secret',userId:'other-user'};
 changed.state.stored=newer;
 resolveStatus('complete');await changed.settle();
 assert.equal(changed.reads(),2,'Re-read the replacement after cleanup loses the race');
 assert.equal(changed.state.stored,newer);
 assert.deepEqual(changed.calls,['finish','drafts:fixture-user','clear']);
 assert.doesNotMatch(changed.text(),/Account deleted/);
 changed.state.finish='pending';changed.press('Check deletion status');await changed.settle();
 assert.equal(changed.state.lastChecked,newer,'Only the new receipt can be retried');
 for (const provider of ['google','discord']) {
   const opt={providers:[provider],cancel:true};
   const social=harness(null,opt);await social.settle();social.open();
   const verify=provider==='google'?'Verify with Google':'Verify with Discord';
   assert.ok(social.button(verify));assert.equal(social.button('Permanently delete account'),undefined);
   assert.ok(!nodes(social.tree()).some(n=>n.props.accessibilityLabel==='Account password'));
   social.press(verify);await social.settle();assert.match(social.text(),/Verification cancelled/);
   opt.cancel=false;social.press(verify);await social.settle();
   assert.ok(social.button('Permanently delete account').props.disabled);
   social.fill('Type DELETE to confirm','DELETE');social.state.expire();await social.settle();
   assert.equal(social.button('Permanently delete account'),undefined);
   assert.ok(social.calls.includes('dispose'));assert.ok(!social.calls.includes('confirm'));
   social.press(verify);await social.settle();social.press('Keep my account');await social.settle();social.open();
   assert.equal(social.button('Permanently delete account'),undefined);
   social.press(verify);await social.settle();social.fill('Type DELETE to confirm','DELETE');
   social.press('Permanently delete account');await social.settle();
   assert.equal(social.calls.filter(c=>c==='confirm').length,1);assert.match(social.text(),/Finishing account deletion/);
 }
 const factors=['Phone','Backup'].map(id=>({id,friendly_name:id,status:'verified',factor_type:'totp'}));
 // Another device removed the last authenticator after this session was cached.
 const removed=harness(null,{providers:['email','google'],factors,freshFactors:[]});
 await removed.settle();removed.open();
 const removedCode=()=>nodes(removed.tree()).find(n=>n.props.accessibilityLabel==='Authenticator code');
 assert.ok(removedCode(),'password path uses the cached factors before provider verification');
 removed.press('Verify with Google');await removed.settle();
 assert.equal(removedCode(),undefined,'a verified empty list must override the cached factors');
 assert.equal(removed.button('Permanently delete account').props.disabled,true);
 removed.fill('Type DELETE to confirm','DELETE');
 assert.equal(removed.button('Permanently delete account').props.disabled,false);
 removed.press('Permanently delete account');await removed.settle();
 assert.equal(removed.calls.filter(c=>c==='confirm').length,1);
 assert.equal(removed.state.totp,undefined);
 for(const provider of ['email','google','discord']) {
   const options={providers:[provider],factors:provider==='email'?factors:[],freshFactors:factors};
   const app=harness(null,options);await app.settle();app.open();
   const otp=()=>nodes(app.tree()).find(n=>n.props.accessibilityLabel==='Authenticator code');
   if(provider==='email')app.fill('Account password','fixture');
   else {
     assert.equal(otp(),undefined);
     app.press(provider==='google'?'Verify with Google':'Verify with Discord');await app.settle();
   }
   assert.ok(otp());assert.ok(app.button('Selected · Phone'));
   app.fill('Type DELETE to confirm','DELETE');app.fill('Authenticator code','12345');
   app.press('Permanently delete account');assert.ok(!app.calls.includes('confirm'));
   app.fill('Authenticator code','123456');app.press('Backup');
   assert.equal(otp().props.value,'');assert.ok(app.button('Permanently delete account').props.disabled);
   app.fill('Authenticator code','012 345');app.fill('Type DELETE to confirm','');
   app.press('Permanently delete account');assert.ok(!app.calls.includes('confirm'));
   app.fill('Type DELETE to confirm','DELETE');app.press('Permanently delete account');await app.settle();
   assert.deepEqual({...app.state.totp},{factorId:'Backup',code:'012345'});
   assert.equal(app.calls.filter(c=>c==='confirm').length,1);
 }
 const closed=harness(null,{factors});await closed.settle();closed.open();
 closed.fill('Authenticator code','123456');closed.press('Keep my account');closed.open();
 assert.equal(nodes(closed.tree()).find(n=>n.props.accessibilityLabel==='Authenticator code').props.value,'');
 let done;const race={providers:['email','google','discord'],session:'first',wait:new Promise(resolve=>{done=resolve;})};
 const multi=harness(null,race);await multi.settle();multi.open();
 multi.fill('Account password','fixture');assert.ok(multi.button('Verify with Discord'));
 multi.press('Verify with Google');race.session='different';await multi.settle();done();await multi.settle();
 assert.deepEqual(multi.calls,['verify:google','dispose']);assert.match(multi.text(),/Normal app/);
 // Even a replacement session for the same user must verify again.
 const sameUser={providers:['google'],session:'first',freshFactors:factors};
 const replaced=harness(null,sameUser);
 await replaced.settle();replaced.open();
 replaced.press('Verify with Google');await replaced.settle();
 replaced.fill('Authenticator code','012345');replaced.fill('Type DELETE to confirm','DELETE');
 assert.equal(replaced.button('Permanently delete account').props.disabled,false);
 sameUser.session='replacement';await replaced.settle();
 assert.match(replaced.text(),/Normal app/);
 assert.deepEqual(replaced.calls,['verify:google','dispose']);
 replaced.open();
 assert.equal(replaced.button('Permanently delete account'),undefined);
 replaced.press('Verify with Google');await replaced.settle();
 for(const label of ['Authenticator code','Type DELETE to confirm']){
   assert.equal(nodes(replaced.tree()).find(n=>n.props.accessibilityLabel===label).props.value,'');
 }
 assert.equal(replaced.button('Permanently delete account').props.disabled,true);
 assert.ok(!replaced.calls.includes('confirm'));
 const failedRead=harness(null,{readError:true});await failedRead.settle();
 assert.match(failedRead.text(),/Unable to open Clu/);assert.match(failedRead.text(),/Unable to load your saved account deletion/);
 assert.ok(!nodes(failedRead.tree()).some(n=>n.type==='LoadingState'));assert.ok(failedRead.button('Retry'));
 assert.doesNotMatch(failedRead.text(),/Delete your account/);assert.equal(failedRead.calls.length,0);
 failedRead.state.readError=false;failedRead.press('Retry');assert.equal(nodes(failedRead.tree()).find(n=>n.type==='LoadingState')?.props.title,'Opening Clu');
 await failedRead.settle();assert.match(failedRead.text(),/Normal app/);assert.equal(failedRead.reads(),2);
 console.log('PASS deletion screen: explicit confirmation, blocked jobs, pending recovery, disabled duplicate submit, restart recovery and completed sign-out');
})().catch(e=>{console.error(e);process.exitCode=1;});

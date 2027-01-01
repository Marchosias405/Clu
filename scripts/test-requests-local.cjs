/* global __dirname */
// Local-only integration test. Creates one temporary account and removes its rows in finally.
const fs = require('fs');
const { localClientConfig, localSql: sql } = require('./local-student-fixtures.cjs');
const vm = require('vm');
const root = require('path').resolve(__dirname, '..');
const { createClient } = require(root + '/node_modules/@supabase/supabase-js');
const ts = require(root + '/node_modules/typescript');
const { url, key } = localClientConfig();
const client = createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
const exportsObject = {};
const compileService = name => ts.transpileModule(fs.readFileSync(root+'/src/lib/'+name+'.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
const offers = {};
vm.runInNewContext(compileService('offers'),{exports:offers,require:()=>({supabase:client}),Error});
const points = {};
vm.runInNewContext(compileService('points'),{exports:points,require:name=>name==='./supabase'?{supabase:client}:offers,Error});
const compiled = ts.transpileModule(fs.readFileSync(root+'/src/lib/requests.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
vm.runInNewContext(compiled,{exports:exportsObject,require: name=>name==='./serverClock'?{serverNow:Date.now}: name==='./supabase'?{supabase:client}:name==='./points'?points:name==='./offers'?offers:{getCampuses:async()=>{const {data,error}=await client.from('campuses').select('*');if(error)throw error;return data.map(r=>({id:r.id,slug:r.slug,displayName:r.display_name}));}},Date,Map,Error});
const check=(v,m)=>{if(!v)throw Error(m);console.log('PASS '+m);};
const rejectsForPoints=async(action,label)=>{let failure;try{await action();}catch(error){failure=error;}check(failure?.code==='P0002',label);};
(async()=>{
 let userId;
 try {
  const email=`request-api-${Date.now()}@sfu.ca`, password=require('crypto').randomBytes(24).toString('hex');
  const signup=await client.auth.signUp({email,password});
  if(signup.error)throw signup.error;
  userId=signup.data.user.id;
  if(!/^[0-9a-f-]{36}$/.test(userId))throw Error('Invalid fixture ID');
  sql(`update auth.users set email_confirmed_at=now() where id='${userId}'; update public.profiles set display_name='API Test',major='Testing',year_of_study=2,campus_id=(select id from campuses where slug='burnaby') where id='${userId}';`);
  const signin=await client.auth.signInWithPassword({email,password});if(signin.error)throw signin.error;
  const ids=[];
  const base={title:'API fixture',description:"O'Brien's study group, 50% done (week_2).",campus:'Burnaby',roomLocation:'Library',deadlineAt:new Date(Date.now()+86400000).toISOString(),points:15,itemSize:'Small',timeLabel:'',location:'',pickupLocation:'Cafe',dropoffLocation:'Library',eventName:'Welcome',eventTask:'Chairs',courseOrSubject:'CMPT 120',studyTopic:'Loops'};
  for(const category of ['DELIVERY','PICKUP','EVENT HELP','STUDY HELP']) {
   if (ids.length===3) {
    const draft={...base,category},before=JSON.stringify(draft);
    let failure;try{await exportsObject.saveRequest(draft);}catch(error){failure=error;}
    check(failure?.code==='P0004' && exportsObject.requestError(failure).includes('3 active requests'),'Fourth active request is blocked with a clear limit message');
    check((await exportsObject.loadRequests('ALL',userId,0)).items.length===3 && JSON.stringify(draft)===before,'Failed capped save preserves existing requests and form data');
    await exportsObject.cancelRequest(userId,ids[2],1,'open');
   }
   const id=await exportsObject.saveRequest({...base,category});ids.push(id);
   const row=await exportsObject.loadRequest(id);
   check(row.description===base.description,'Preserve apostrophes and punctuation as data for '+category);
   check(row.category===category && row.ownerId===userId && row.points===15,'Persist and reload '+category);
   check(category==='EVENT HELP'?row.eventTask==='Chairs':category==='STUDY HELP'?row.studyTopic==='Loops':row.dropoffLocation==='Library','Detail mapping '+category);
  }
  const page=await exportsObject.loadRequests('ALL',userId,0);check(page.items.length===4,'Owner history');
  for (const owner of [null, userId]) {
    const routes = (await exportsObject.loadRequests('DELIVERY', owner, 0)).items;
    check(ids.slice(0, 2).every(id => routes.some(row => row.id === id)) &&
      routes.every(row => ['DELIVERY', 'PICKUP'].includes(row.category)),
      'Delivery includes historical pickups in ' + (owner ? 'My requests' : 'the feed'));
  }
  check(page.items.filter(row=>row.status==='open').length===3,'Cancelling frees a slot without removing request history');
  const filtered=await exportsObject.loadRequests('STUDY HELP',null,0);check(filtered.items.some(r=>r.id===ids[3]),'Feed RPC with embedded detail loading');
  await exportsObject.saveRequest({...base,category:'DELIVERY',title:'Edited'},ids[0]);check((await exportsObject.loadRequest(ids[0])).title==='Edited','Edit persists');
  await exportsObject.cancelRequest(userId,ids[0],1,'open');check((await exportsObject.loadRequest(ids[0])).status==='cancelled','Cancellation persists');
  const feed=await exportsObject.loadRequests('ALL',null,0);check(!feed.items.some(r=>r.id===ids[0]),'Cancelled excluded from feed');
  await exportsObject.setRequestArchived(userId,ids[0],true);
  const archivedDetail=await exportsObject.loadRequest(ids[0]);
  check(Boolean(archivedDetail.ownerArchivedAt)&&archivedDetail.status==='cancelled'&&archivedDetail.pickupLocation==='Cafe','Archive marker maps without deleting request details');
  const currentHistory=await exportsObject.loadRequests('ALL',userId,0);
  const archivePage=await exportsObject.loadRequests('ALL',userId,0,true);
  check(currentHistory.items.length===3&&!currentHistory.items.some(r=>r.id===ids[0]),'Default owner history excludes archived requests');
  check(archivePage.items.length===1&&archivePage.items[0].id===ids[0],'Archived history selects only archived requests');
  check((await exportsObject.loadRequests('PICKUP',userId,0,true)).items.length===0,'Archived history keeps category filters');
  await exportsObject.setRequestArchived(userId,ids[0],false);
  check((await exportsObject.loadRequest(ids[0])).ownerArchivedAt===null&&(await exportsObject.loadRequests('ALL',userId,0)).items.length===4,'Restore returns history to the default list');
  let staleAccountFailure;
  try{await exportsObject.setRequestArchived(require('crypto').randomUUID(),ids[0],true);}catch(error){staleAccountFailure=error;}
  check(Boolean(staleAccountFailure)&&(await exportsObject.loadRequest(ids[0])).ownerArchivedAt===null,'Archive refuses a changed account before modifying history');
  sql(`update public.requests set deadline_at=clock_timestamp()-interval '1 minute' where id='${ids[1]}';`);
  await exportsObject.setRequestArchived(userId,ids[1],true);
  const expiredArchive=await exportsObject.loadRequest(ids[1]);
  check(expiredArchive.status==='expired'&&Boolean(expiredArchive.ownerArchivedAt)&&expiredArchive.dropoffLocation==='Library','Archiving elapsed open request preserves details and expires it');
  check((await exportsObject.loadRequests('DELIVERY',userId,0,true)).items.some(row => row.id === ids[1]),
    'Archived pickups are included in Delivery');
  await exportsObject.setRequestArchived(userId,ids[1],false);
  check((await exportsObject.loadRequest(ids[1])).status==='expired','Restoring expired history does not reopen the request');
  // Boundary setup is restricted to this disposable account, never user wallets.
  sql(`update public.points_wallets set balance=110 where profile_id='${userId}';`);
  await rejectsForPoints(()=>exportsObject.saveRequest({...base,category:'DELIVERY',points:111}),'Typed save blocks 111 points with 110 available');
  const campus=await client.from('campuses').select('id').eq('slug','burnaby').single();if(campus.error)throw campus.error;
  const payload={category:'delivery',title:base.title,description:base.description,campus_id:campus.data.id,room_location:base.roomLocation,deadline_at:base.deadlineAt,points:111,item_size:'small',details:{pickup_location:'Cafe',dropoff_location:'Library'}};
  const direct=await client.rpc('save_my_request',{p_payload:payload});
  check(direct.error?.code==='P0002','Direct RPC cannot bypass the posting limit');
  const other = { ownerId: userId, category: 'OTHER', title: 'Find my water bottle', description: base.description,
    deadlineAt: base.deadlineAt, roomLocation: 'Gym', peopleNeeded: 2, points: 55 };
  await rejectsForPoints(() => exportsObject.saveRequest({ ...other, points: 56 }), 'Quote includes every helper');
  const otherId = await exportsObject.saveRequest(other);
  const otherRow = await exportsObject.loadRequest(otherId);
  check(otherRow.category === 'OTHER' && otherRow.peopleNeeded === 2 && otherRow.points === 55 &&
    otherRow.campus === 'Burnaby' && otherRow.roomLocation === 'Gym' && !otherRow.pickupLocation,
    'Other round-trips with profile campus, one task location and the per-person reward');
  const otherFeed = await exportsObject.loadRequests('OTHER', userId, 0);
  check(otherFeed.items.some(row => row.id === otherId), 'Other is filterable in My requests');
  await exportsObject.saveRequest({ ...other, peopleNeeded: 1 }, otherId);
  check((await exportsObject.loadRequest(otherId)).peopleNeeded === 1, 'Poster may adjust team size on an open request');
  await exportsObject.cancelRequest(userId, otherId, 1, 'open');
  const exact=await exportsObject.saveRequest({...base,category:'DELIVERY',points:110});
  check((await exportsObject.loadRequest(exact)).points===110,'Exactly 110 available points can be offered');
  await rejectsForPoints(()=>exportsObject.saveRequest({...base,category:'DELIVERY',points:111,title:'Rejected edit'},exact),'Typed edit blocks an unaffordable increase');
  const unchanged=await exportsObject.loadRequest(exact);
  check(unchanged.points===110&&unchanged.title===base.title&&unchanged.pickupLocation==='Cafe','Failed edit preserves request and details');
  sql(`update public.points_wallets set reserved=30 where profile_id='${userId}';`);
  await rejectsForPoints(()=>exportsObject.saveRequest({...base,category:'PICKUP',points:81}),'Posting excludes points reserved for other work');
  const reservedDirect=await client.rpc('save_my_request',{p_payload:{...payload,points:81}});
  check(reservedDirect.error?.code==='P0002','Direct RPC also excludes reserved points');
  await exportsObject.saveRequest({...base,category:'DELIVERY',points:80},exact);
  check((await exportsObject.loadRequest(exact)).points===80,'Editing down to the available balance succeeds');
  const wallet=await points.readWallet(userId);
  check(wallet.balance===110&&wallet.reserved===30&&wallet.available===80,'Posting and editing do not spend or reserve additional points');
  // Make archived history newer than every visible row. Filtering after LIMIT
  // would incorrectly return an empty default page and truncate archive pages.
  const visibleIds=(await exportsObject.loadRequests('ALL',userId,0)).items.map(r=>r.id).sort();
  for (let i = 0; i < 21; i++) {
    const id = await exportsObject.saveRequest({ ...base, category: 'DELIVERY', points: 10 });
    await exportsObject.cancelRequest(userId, id, 1, 'open');
    await exportsObject.setRequestArchived(userId, id, true);
  }
  const afterArchiveIds=(await exportsObject.loadRequests('ALL',userId,0)).items.map(r=>r.id).sort();
  check(JSON.stringify(visibleIds)===JSON.stringify(afterArchiveIds),'Server-side archive filtering happens before pagination');
  const archivedFirst=await exportsObject.loadRequests('ALL',userId,0,true);
  const archivedSecond=await exportsObject.loadRequests('ALL',userId,archivedFirst.nextOffset,true);
  check(archivedFirst.items.length===20&&archivedFirst.hasMore&&archivedSecond.items.length===1&&!archivedSecond.hasMore,'Archived history paginates independently across twenty rows');
  check(new Set([...archivedFirst.items,...archivedSecond.items].map(r=>r.id)).size===21,'Archived pages contain no missing or duplicated requests');
  // Real onboarding allows a student to leave campus unspecified.
  sql(`update public.profiles set campus_id=null where id='${userId}';`);
  const route = {ownerId:userId, category:'DELIVERY', title:'Deliver the posters',
    description:base.description, deadlineAt:base.deadlineAt, points:15, peopleNeeded:1,
    pickupLocation:'Copy shop', roomLocation:'Copy shop', dropoffLocation:'Atrium'};
  const deliveryId = await exportsObject.saveRequest(route);
  const delivery = await exportsObject.loadRequest(deliveryId);
  check(delivery.campusId === undefined && delivery.campus === undefined && delivery.location === 'Copy shop'
    && delivery.pickupLocation === 'Copy shop' && delivery.dropoffLocation === 'Atrium',
    'Two-step delivery saves without campus and without a made-up location label');
  await exportsObject.saveRequest({...route, dropoffLocation:'Library'}, deliveryId);
  check((await exportsObject.loadRequest(deliveryId)).dropoffLocation === 'Library', 'Editing a delivery also works without campus');
 } finally {
  await client.auth.signOut();
  if(userId)sql(`delete from public.requests where owner_id='${userId}'; delete from auth.users where id='${userId}';`);
 }
})().catch(e=>{console.error(e.message);process.exitCode=1;});

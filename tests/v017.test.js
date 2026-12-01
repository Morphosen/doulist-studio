import {test} from 'node:test';
import assert from 'node:assert/strict';
import {match,parse,score,subjectUrl,freezeIdentity,assertIdentity} from '../src/core.js';
import {BrowserAdapter,pageEvidence,inspectPage} from '../src/site.js';
import {DemoAdapter} from './helpers/demo-adapter.js';
import {newStrictJob,runStrict,strictAudit,previewRepair,canReleasePlan,settleForRepair,PLAN_VERSION} from '../src/strict.js';
import {runQueue,verifyQueue} from '../src/queue.js';
import {sessionAdapter} from '../src/session.js';
import {TrafficGate,TrafficStop,DAY} from '../src/traffic.js';
import {rememberApproved,rememberedHint,resolveCandidates,memoryKey} from '../src/remembered.js';
import {blank,normalizeWorkspace,putCache,MATCHER_VERSION} from '../src/store.js';
import {WorkspaceRepository,LEGACY_KEY,decodeWorkspace,openDriver} from '../src/repository.js';
import {memoryDriver} from './helpers/memory-driver.js';
import {idbDouble} from './helpers/idb-double.js';
const group='https://music.douban.com/albums/10';
const row={artist:'Band',title:'Record',year:'2000',edition:'',parseIssue:'',url:'',rank:'1',key:'r1',note:'source note'};
const c=(id='1',patch={})=>({id,url:subjectUrl(id),title:'Record',artist:'Band',year:'2000',albumType:'Album',edition:'Album / CD',source:'detail',...patch});
const family=(patch={})=>[c('1',{versionGroup:group,groupComplete:true,groupRatingCount:1000,...patch}),c('2',{versionGroup:group,groupComplete:true,groupRatingCount:10})];
const approved=(patch={})=>({...row,candidates:[c()],selected:'1',searchState:'manual',...patch});
const state=(mode='demo')=>{const s=blank();s.mode=mode;s.rows=[approved()];s.job=newStrictJob(s.rows,{target:'10',mode,displayOrder:'oldest'});return s;};
const snap=(ids=[],patch={})=>({ids,complete:true,owner:'owner',target:'10',total:ids.length,displayOrder:'oldest',...patch});
const pg=(ids=[],patch={})=>({ids,rowKeys:ids.map(id=>`https://music.douban.com/subject/${id}`),rows:ids.length,recognized:ids.length>0,empty:ids.length===0,count:ids.length,next:null,owner:'owner',title:'List',chronological:true,musicRows:true,...patch});
const mockedPage=x=>{const a=new BrowserAdapter();a.navigate=async()=>{};a.op=async()=>x;return a;};
const repo=(d,legacy={})=>new WorkspaceRepository(d,{blank,normalize:normalizeWorkspace,legacyRead:async()=>legacy});
const read=async d=>decodeWorkspace((await d.read()).records);

test('incompatible releases cannot win on popularity or veto an otherwise strong original',()=>{
 for(const albumType of ['Live','LIVE','现场','現場','演唱会','演唱會','Compilation','精选','EP','Single','视频']){
   const candidates=family({albumType}); assert.equal(match(row,candidates).selected,'2',albumType); assert.equal(match(row,candidates.slice(0,1)).selected,null,albumType);
 }
 for(const edition of ['Remaster / CD','重制 / CD','Deluxe / CD','周年 / CD','remix / CD','复刻 / CD']){
   const candidates=family({edition}); assert.equal(match(row,candidates).selected,'2',edition); assert.equal(match(row,candidates.slice(0,1)).selected,null,edition);
 }
 assert.equal(match(row,family()).selected,'1');assert.equal(match({...row,edition:'Live'},family({albumType:'Live'})).selected,null);
});
test('partial summary cannot silently authorize newly discovered critical version warnings',()=>{
 const identity=freezeIdentity(c('1',{source:'version-summary',edition:'CD',versionGroup:group}));
 const current=c('1',{versionGroup:group});assert.doesNotThrow(()=>assertIdentity({id:'1',identity},current));
 for(const patch of [{edition:'Remaster / CD'},{editionWarning:true},{albumType:'Live'},{versionGroup:null}])assert.throws(()=>assertIdentity({id:'1',identity},{...current,...patch}),/复核|审核|变化/);
 assert.throws(()=>newStrictJob([approved({candidates:[c('1',{source:'version-summary'})]})],{target:'10',mode:'live',displayOrder:'oldest'}),/完整详情/);
});
test('malformed one row two IDs, two subjects, and unknown page never prove member presence',async()=>{
 for(const x of [pg(['1','2'],{rows:1,rowKeys:[subjectUrl('1').slice(0,-1)],count:1}),pg(['2'],{rowKeys:[subjectUrl('1').slice(0,-1)]}),pg(['1'],{recognized:false}),pg(['1','1']),pg(['1'],{rowKeys:[null]})]){assert.equal(pageEvidence(x),false);assert.equal(await mockedPage(x).contains('10','1'),'unknown');}
});
test('typed mixed list can prove music presence, not strict music-only chronology',async()=>{
 const x=pg(['1'],{rows:2,count:2,rowKeys:['https://music.douban.com/subject/1','https://movie.douban.com/subject/2'],musicRows:false});assert.equal(pageEvidence(x),true);assert.equal((await mockedPage(x).snapshot('10')).complete,true);await assert.rejects(mockedPage(x).snapshotOrdered('10'),/音乐条目结构/);
});
test('explicit empty without count succeeds; unrecognized zero/filtered empty fails',async()=>{
 const s=await mockedPage(pg([],{count:null})).snapshotOrdered('10');assert.equal(s.complete,true);assert.equal(s.total,0);
 for(const patch of [{empty:false},{count:1},{next:'https://www.douban.com/doulist/10/?start=25'}])assert.equal((await mockedPage(pg([],patch)).snapshot('10')).complete,false);
});
test('hinted page uses same evidence contract and rejects bogus positive proof',async()=>{const a=mockedPage(pg(['1','2'],{rows:1,rowKeys:['https://music.douban.com/subject/1'],count:1}));a.owner='owner';a.memberHint={target:'10',owner:'owner',url:'https://www.douban.com/doulist/10/?start=25'};await assert.rejects(a.verifyMember('10','2'),/结构异常/);});
test('login classification leaves cooldown unchanged; actual restriction remains 24h',async()=>{
 let data=null,now=1000000;const gate=new TrafficGate({read:async()=>data,write:async x=>{data=structuredClone(x)},now:()=>now,random:()=>0,quiet:()=>false});
 const a=new BrowserAdapter({traffic:gate});a.inspect=async()=>{throw Object.assign(Error('需要登录豆瓣，请登录'),{code:'login'});};await assert.rejects(a.op('detail'),e=>e.code==='login'&&e.networkHalt);assert.equal(data,null);
 a.inspect=async()=>{throw Object.assign(Error('HTTP 429'),{code:'restricted'});};await assert.rejects(a.op('detail'),/429/);assert.ok(data.until>=now+DAY);
});
test('inspectPage distinguishes login and CAPTCHA (minimal DOM stub)',()=>{
 const run=(pathname,title)=>new Function('location','document','getComputedStyle',`return (${inspectPage.toString()})('detail',{id:'1'})`)({hostname:'music.douban.com',pathname,href:'https://music.douban.com'+pathname},{title,querySelectorAll:()=>[],querySelector:()=>null},()=>({}));
 assert.equal(run('/login','登录豆瓣').code,'login');assert.equal(run('/verify','安全验证').code,'restricted');
});
test('search query whitespace normalization, but different query remains rejected',()=>{
 const run=q=>new Function('location','document','getComputedStyle',`return (${inspectPage.toString()})('search',{query:'Band   Record'})`)({hostname:'search.douban.com',pathname:'/music/subject_search',href:'https://search.douban.com/music/subject_search?search_text='+encodeURIComponent(q)},{title:'搜索',querySelectorAll:()=>[],querySelector:()=>({innerText:'没有找到'})},()=>({}));
 assert.equal(run('Band Record').empty,true);assert.ok(run('Other Record').error);
});
test('cached navigation without loading event requires different documentId; later inspect pinned',async()=>{
 const old=globalThis.chrome;let doc='old',target=null;const url='https://music.douban.com/subject/1/';globalThis.chrome={tabs:{get:async()=>({id:1,url,status:'complete'}),onUpdated:{addListener(){},removeListener(){}},reload:async()=>{doc='new';}},scripting:{executeScript:async opts=>{if(opts.func===inspectPage){target=opts.target;return [{result:c()}];}return [{documentId:doc,result:10}];}}};try{const a=new BrowserAdapter();a.tab=1;await a.navigatePage(url);assert.equal(a.documentId,'new');await a.inspect('detail',{id:'1'});assert.deepEqual(target.documentIds,['new']);}finally{globalThis.chrome=old;}
});
test('post-click visible error retains uncertain semantics and no second submit',async()=>{
 const a=new BrowserAdapter();a.owner='me';a.silent.begin({owner:'me',target:'10',confirmed:true});let clicks=0;a.op=async name=>name==='dialog'?(clicks++,{submitted:true}):{errors:['容量超限']};await assert.rejects(a.commit('10',{id:'1'}),/容量超限.*禁止重发/);assert.equal(clicks,1);
});
test('session constructor rejects all nonpositive/noninteger/oversized blocks and wrong target',()=>{
 for(const blockSize of [-1,0,NaN,Infinity,.5,'25',101])assert.throws(()=>sessionAdapter({},'10',snap(),{blockSize}),/blockSize/);
 assert.throws(()=>sessionAdapter({},'10',snap([],{target:'11'})),/初始/);assert.throws(()=>sessionAdapter({},'10',snap(['1','1'])),/初始/);
});
test('CSV malformed columns, missing header, duplicate and invalid year all surface issues',()=>{
 for(const input of ['artist,title,year\nBand,Record,2000,UNEXPECTED','rank,artist,unknown\n1,Band,Record','artist,title,album\nBand,Record,Other','artist,title,year\nBand,Record,20','artist,title,unknown\nBand,Record,extra']){const rows=parse(input,{format:'csv'});assert.equal(rows.length,1);assert.ok(rows[0].parseIssue,input);assert.equal(rows[0].artist,'Band');assert.ok(rows[0].rawCells.length);}
 assert.equal(parse('Band,Record,2000',{format:'csv-positional'})[0].parseIssue,'');assert.equal(parse('artist,title,note\nBand,"Record, Vol. 2","line 1\nline 2"',{format:'csv-header'})[0].parseIssue,'');
});
test('numeric artist names, explicit ranks, contiguous plain ranks, edition suffixes and bracket years',()=>{
 const r=parse('100 gecs — 1000 gecs (2019)\n50 Cent — Get Rich or Die Tryin’ (2003)\n1975 — Example [2024]');assert.deepEqual(r.map(x=>x.artist),['100 gecs','50 Cent','1975']);assert.deepEqual(r.map(x=>x.rank),['1','2','3']);assert.equal(r[2].year,'2024');
 assert.equal(parse('100. 50 Cent — Record (2000)')[0].artist,'50 Cent');assert.equal(parse('1 Band — A\n2 Band — B')[1].artist,'Band');
 const a=parse('Artist - Album - Remastered (2020)')[0];assert.deepEqual([a.artist,a.title,a.edition,a.year],['Artist','Album','Remastered','2020']);const b=parse('Artist — Album (2024 Deluxe)')[0];assert.deepEqual([b.title,b.year,b.edition],['Album','2024','Deluxe']);assert.ok(parse('Artist - Album - Ambiguous')[0].parseIssue);
});
test('cross-language medium equivalence, but real medium conflict still penalized',()=>{assert.equal(score({...row,edition:'Vinyl'},c('1',{edition:'专辑 / 黑胶'})).score,100);assert.equal(score({...row,edition:'数字'},c('1',{edition:'Album / Digital'})).score,100);assert.equal(score({...row,edition:'Vinyl'},c()).score,70);});
test('distinguish row review vs batch accepted, old/manual provenance preserved, batch not offline trusted',async()=>{
 const k=memoryKey(row),manual=rememberApproved({},[approved()],1),auto=rememberApproved({},[approved({searchState:'preselected'})],1);assert.equal(manual[k].approvalOrigin,'manual-row');assert.equal(auto[k].approvalOrigin,'batch-accepted-auto');assert.equal(manual[k].matcherVersion,MATCHER_VERSION);assert.deepEqual(rememberApproved(manual,[approved({searchState:'preselected'})],2),manual);
 let reads=0;const result=await resolveCandidates({...blank(),mode:'live',remembered:auto},row,{detail:async()=>{reads++;return c();}},{historicalPreview:true});assert.equal(reads,1);assert.equal(result.selected,null);
});
test('forceFreshSearch bypasses cache and remembered, ignoreRemembered alone does not',async()=>{const s={...blank(),mode:'live',remembered:rememberApproved({},[approved()])};putCache(s,row,[c()]);let n=0;const a={search:async()=>{n++;return [c()];}};await resolveCandidates(s,{...row,ignoreRemembered:true},a);assert.equal(n,0);await resolveCandidates(s,row,a,{forceFreshSearch:true});assert.equal(n,1);});
test('known old plan versions audit read-only, reject execution, explicit settlement does not resend',async()=>{const j=state('live').job;j.planVersion=4;assert.equal(strictAudit(j,snap(['1'])).orderOK,true);let calls=0;await assert.rejects(runStrict(j,{add:async()=>calls++},async()=>{}),/版本过旧/);assert.equal(calls,0);j.baseline=[];j.owner='owner';j.items[0].state='uncertain';j.items[0].attempts=1;settleForRepair(j,snap(), '1');assert.equal(j.items[0].state,'failed');j.planVersion=999;assert.throws(()=>strictAudit(j,snap()),/版本过旧/);});
test('intent persisted then pause: withdrawal durable, no submit, can release plan',async()=>{const j=state().job;let pause=false,clicks=0;await runStrict(j,{snapshotOrdered:async()=>snap(),contains:async()=> 'absent',add:async()=>clicks++},async()=>{if(j.items[0].state==='sending')pause=true;},{paused:()=>pause});assert.equal(clicks,0);assert.equal(j.items[0].attempts,0);assert.equal(j.items[0].state,'pending');assert.equal(j.history.at(-1).event,'intent-withdrawn');assert.equal(canReleasePlan(j),true);});
test('budget stops after intent: explicitly not sent rolled back, ambiguous error never release',async()=>{for(const known of [true,false]){const j=state().job,a={snapshotOrdered:async()=>snap(),contains:async()=> 'absent',prepare:async()=>{},commit:async()=>{if(known)throw new TrafficStop('budget');throw Error('unknown');}};if(known)await assert.rejects(runStrict(j,a,async()=>{}),/budget/);else await runStrict(j,a,async()=>{});assert.equal(j.items[0].attempts,known?0:1);assert.equal(canReleasePlan(j),known);}});
test('repair keeps source ranking note, refreshes selected identity and display, rejects inconsistent real candidate',()=>{const j=state('live').job;j.baseline=[];j.owner='owner';const next=c('2',{artist:'Band alias',title:'Record alternate'});const p=previewRepair(j,snap(),{rank:'1',id:'2',url:next.url,candidate:next});assert.equal(p.next[0].matchedTitle,next.title);assert.equal(p.next[0].matchedArtist,next.artist);assert.equal(p.next[0].note,j.items[0].note);assert.throws(()=>previewRepair(j,snap(),{rank:'1',id:'2',url:next.url,candidate:c()}),/真实详情/);});
test('demo note roundtrip verified; real missing or different notes never verified',async()=>{const s=state(),a=new DemoAdapter(s,[]);await runStrict(s.job,a,async()=>{});assert.equal(s.job.audit.noteStatus,'verified');assert.equal(s.job.audit.status,'verified');assert.equal(strictAudit(s.job,snap(['1'],{owner:'demo'})).noteStatus,'unknown');assert.equal(strictAudit(s.job,snap(['1'],{owner:'demo',notes:{'1':'wrong'}})).noteStatus,'mismatch');});
test('generic persistence error after remote commit never retries save or send',async()=>{const j=state().job;let writes=0,failedSaves=0;const a={snapshotOrdered:async()=>snap(writes?['1']:[]),contains:async()=> 'absent',add:async()=>{writes++;}};await assert.rejects(runStrict(j,a,async()=>{if(writes){failedSaves++;throw Error('disk broken');}}),e=>e.storageStop);assert.equal(writes,1);assert.equal(failedSaves,1);});
test('ordinary known not-sent quota pause does not inflate attempts',async()=>{const j={target:'10',items:[{id:'1',state:'pending',attempts:0}]};await assert.rejects(runQueue(j,{contains:async()=> 'absent',prepare:async()=>{},commit:async()=>{throw new TrafficStop('budget');}},async()=>{}),/budget/);assert.equal(j.items[0].attempts,0);assert.equal(j.items[0].state,'pending');});
test('verify interrupted exposes incomplete current round and old observation',async()=>{const j={target:'10',items:[{id:'1',state:'verified',attempts:1},{id:'2',state:'verified',attempts:1,observation:{at:'old',result:'present'}}]};await verifyQueue(j,{contains:async()=> 'present'},async()=>{},{paused:()=>j.verification.checked===1});assert.equal(j.verification.complete,false);assert.equal(j.verification.checked,1);assert.equal(j.items[1].observation.at,'old');});
test('matcher normalization persists before export, old cache removed atomically',async()=>{const d=await openDriver(idbDouble().factory),s=blank();s.matcherVersion=MATCHER_VERSION-1;s.cache.old={items:[],version:1};const r=repo(d,{[LEGACY_KEY]:s});await r.load();const raw=await d.read();const meta=raw.head;const oldState=decodeWorkspace(raw.records);oldState.matcherVersion=MATCHER_VERSION-1;oldState.cache.old={items:[],version:1};const oldRepo=new WorkspaceRepository(d,{blank,normalize:x=>x});const x=await oldRepo.load();x.matcherVersion=oldState.matcherVersion;x.cache=oldState.cache;await oldRepo.save(x);const next=repo(d);await next.load();const b=await d.exportLocal();assert.equal(b.workspace.matcherVersion,MATCHER_VERSION);assert.deepEqual(b.workspace.cache,{});assert.ok(b.head.revision>meta.revision);});
test('scoped job and row saves do not encode remembered records, preserve actual durable state',async()=>{const d=memoryDriver(),r=repo(d,{[LEGACY_KEY]:state()});const s=await r.load();s.remembered.big={conflict:true,at:1};await r.save(s);let encoded=0;Object.defineProperty(s.remembered.big,'toJSON',{value:()=>{encoded++;return {conflict:true,at:1}}});s.rows[0].note='edit';await r.save(s,{rowIndex:0});await runStrict(s.job,new DemoAdapter(s,[]),(_j,hint)=>r.save(s,{jobOnly:true,...hint}));assert.equal(encoded,0);const restored=await read(d);assert.equal(restored.rows[0].note,'edit');assert.equal(restored.job.items[0].state,'verified');assert.deepEqual(restored.remembered.big,{conflict:true,at:1});assert.equal(restored.job.audit.noteStatus,'verified');});
test('scoped intent and journal abort remain atomic, no send',async()=>{const {factory,control}=idbDouble(),d=await openDriver(factory),r=repo(d,{[LEGACY_KEY]:state()});const s=await r.load();let writes=0;const a={snapshotOrdered:async()=>snap(),contains:async()=> 'absent',add:async()=>writes++};await assert.rejects(runStrict(s.job,a,(_j,hint)=>{if(s.job.items[0].state==='sending')control.failStore='journal';return r.save(s,{jobOnly:true,...hint});}),/事务未确认/);assert.equal(writes,0);assert.equal((await read(d)).job.items[0].state,'pending');});
test('encoding failure poisons session even before native transaction',async()=>{const d=memoryDriver(),r=repo(d,{[LEGACY_KEY]:state()});const s=await r.load();s.rows[0].bad=1n;await assert.rejects(r.save(s,{rowIndex:0}),e=>e.storageStop);assert.equal(r.blocked,true);assert.equal((await read(d)).rows[0].bad,undefined);});

test('invalid persisted workspace enters diagnostic-only path, does not replace old records',async()=>{const d=await openDriver(idbDouble().factory),legacy=state(),old=new WorkspaceRepository(d,{blank,normalize:x=>x,legacyRead:async()=>({[LEGACY_KEY]:legacy})}),s=await old.load();s.rows.push(structuredClone(s.rows[0]));await old.save(s);const before=await d.read();const next=repo(d);await assert.rejects(next.load(),/记录键/);assert.deepEqual(await d.read(),before);const diagnostic=await next.exportLocal();assert.equal(diagnostic.workspace.rows.length,2);});
test('raw legacy backup preserved when first migration fails',async()=>{const d=await openDriver(idbDouble().factory),old=state();old.rows.push(structuredClone(old.rows[0]));const r=repo(d,{[LEGACY_KEY]:old});await assert.rejects(r.load(),/记录键/);const diagnostic=await r.exportLocal();assert.equal(diagnostic.head,null);assert.equal(diagnostic.rawLegacyWorkspace.rows.length,2);});
test('spreadsheet formula guard also handles whitespace/control prefixes, JSON source stays intact',async()=>{const {csvSpreadsheetCell}=await import('../src/core.js');for(const text of ['=1+1','  =1+1','\u2003+1','\u0001@A','\tA','\rA'])assert.ok(csvSpreadsheetCell(text).startsWith('"\''),JSON.stringify(text));assert.equal(csvSpreadsheetCell('A "Record"'),'"A ""Record"""');});
test('ordinary old uncertain plan can be settled without authorizing retry',async()=>{const {settleCollection}=await import('../src/queue.js');const j={target:'10',owner:'owner',policy:'collection',items:[{id:'1',state:'uncertain',attempts:1}]};assert.throws(()=>settleCollection(j,snap([],{complete:false}),'1'));settleCollection(j,snap(),'1');assert.equal(j.items[0].state,'failed');assert.equal(j.items[0].attempts,1);});

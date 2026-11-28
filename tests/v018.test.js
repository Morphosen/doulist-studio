import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SilentGate,SilentStop,accountId} from '../src/silent.js';
import {BrowserAdapter,inspectPage} from '../src/site.js';
import {runQueue} from '../src/queue.js';
import {authorizeRankedRetry,newStrictJob,runStrict} from '../src/strict.js';
import {subjectUrl} from '../src/core.js';
const grant=(gate,opts={})=>gate.begin({owner:'me',target:'42',confirmed:true,...opts});
const noop=async()=>{};
const item=id=>({id:String(id),state:'pending',attempts:0,note:'note'});
const collection=()=>({target:'42',items:[item(1),item(2),item(3)]});
const rows=n=>Array.from({length:n},(_,i)=>({rank:String(i+1),artist:'Band',title:'Record '+(i+1),year:'2000',edition:'',note:'',key:'r'+i,selected:String(i+1),searchState:'manual',candidates:[{id:String(i+1),url:subjectUrl(String(i+1)),artist:'Band',title:'Record '+(i+1),year:'2000',albumType:'Album',edition:'CD',source:'detail'}]}));
const ranked=()=>newStrictJob(rows(3),{target:'42',mode:'live',displayOrder:'newest'});
function service({existing=[],fault=null}={}){const members=[...existing],writes=[],checks=[];return {members,writes,checks,async contains(t,id){checks.push(id);return members.includes(id)?'present':'absent';},async snapshotOrdered(){checks.push('ordered');return {ids:[...members].reverse(),total:members.length,complete:true,owner:'me',displayOrder:'newest',target:'42'};},async add(t,i){writes.push(i.id);if(fault==='before')throw Error('lost response');members.push(i.id);if(fault==='after')throw Error('lost response');}};}

test('silent gate starts closed, explicit true required, batch needs independently attested test',()=>{const g=new SilentGate();assert.throws(()=>g.check('me','42'),SilentStop);assert.throws(()=>grant(g,{confirmed:'true'}),/关闭/);assert.throws(()=>grant(g,{mode:'batch'}),/测试|检查/);assert.equal(grant(g).evidence,'user-attested');});
test('account inputs are exact identifiers, not nicknames or offsite URLs',()=>{assert.equal(accountId('https://www.douban.com/people/123/'),'123');assert.equal(accountId('my-id'),'my-id');for(const x of ['https://evil.example/people/123/','https://www.douban.com/people/a/?q=1','https://www.douban.com/doulist/42/','my name',''])assert.equal(accountId(x),null);});
test('confirmation tied to owner and target, never permits changed account',()=>{const g=new SilentGate();grant(g);assert.throws(()=>g.check('other','42'),/账户/);assert.throws(()=>g.check('me','43'),/目标/);assert.equal(g.attempts,0);});
test('permit expires and clock rollback fails closed; new session cannot reuse',()=>{let t=100;const g=new SilentGate({now:()=>t,maxAge:20});grant(g);t=120;assert.throws(()=>g.check('me','42'),/过期/);t=99;assert.throws(()=>g.check('me','42'),/过期/);g.close();assert.throws(()=>g.check('me','42'),/缺失/);assert.throws(()=>new SilentGate().check('me','42'),/缺失/);});
test('pilot consumes exactly one attempt; read binding still usable for independent verification',()=>{const g=new SilentGate();grant(g);g.consume('me','42');assert.throws(()=>g.consume('me','42'),/额度/);g.checkBinding('me','42');assert.equal(g.attempts,1);});
test('batch manual attestation permits multiple submissions but cannot survive close',()=>{const g=new SilentGate();grant(g,{mode:'batch',tested:true});for(let i=0;i<500;i++)g.consume('me','42');assert.equal(g.attempts,500);g.close();assert.throws(()=>g.consume('me','42'),SilentStop);});
test('actual BrowserAdapter blocks native dialog and commit before traffic without a grant',async()=>{let calls=0;const a=new BrowserAdapter({traffic:{before:async()=>calls++}});a.owner='me';a.inspect=async()=>{calls++;return {submitted:true};};await assert.rejects(a.op('open-dialog',{target:'42'}),SilentStop);await assert.rejects(a.op('dialog',{target:'42',commit:true}),SilentStop);assert.equal(calls,0);});
test('gate rechecked after traffic delay; stale permission does not click or trigger cooldown',async()=>{let t=0,calls=0,faults=0;const g=new SilentGate({now:()=>t,maxAge:10}),a=new BrowserAdapter({silent:g,traffic:{before:async()=>{t=10;},fault:async()=>faults++}});a.owner='me';grant(g);a.inspect=async()=>{calls++;};await assert.rejects(a.op('dialog',{target:'42',commit:true}),e=>e.notSent&&e.networkHalt);assert.equal(calls,0);assert.equal(faults,0);});
test('lost native commit response consumes pilot permission, no second invocation',async()=>{const a=new BrowserAdapter();a.owner='me';grant(a.silent);let clicks=0;a.inspect=async()=>{clicks++;throw Error('lost');};await assert.rejects(a.op('dialog',{target:'42',commit:true}),/lost/);await assert.rejects(a.op('dialog',{target:'42',commit:true}),/额度/);assert.equal(clicks,1);});
test('mismatched initial snapshot cannot bind wrong account or trigger a cooldown',async()=>{const a=new BrowserAdapter({traffic:{fault:async()=>assert.fail('no cooldown')}});grant(a.silent);a.navigate=noop;a.op=async()=>({owner:'other',count:0,empty:true,rows:0,ids:[],rowKeys:[]});await assert.rejects(a.snapshot('42'),SilentStop);assert.equal(a.owner,null);});
test('strict pilot uses one real queue submission in execution order, audits prefix, then resumes without duplicate',async()=>{const j=ranked(),a=service();await runStrict(j,a,noop,{maxWrites:1,exclusive:true});assert.deepEqual(a.writes,['3']);assert.equal(j.items[0].state,'verified');assert.equal(j.items[1].state,'pending');assert.deepEqual(j.audit.observedIds,['3']);assert.equal(a.checks.filter(x=>x==='ordered').length,2);await runStrict(j,a,noop,{exclusive:true});assert.deepEqual(a.writes,['3','2','1']);assert.equal(j.audit.orderOK,true);});
test('ordinary pilot skips already-existing items and stops after one verified new member',async()=>{const j=collection(),a=service({existing:['1']});await runQueue(j,a,noop,{maxWrites:1});assert.deepEqual(a.writes,['2']);assert.deepEqual(j.items.map(x=>x.state),['existing','verified','pending']);await runQueue(j,a,noop);assert.deepEqual(a.writes,['2','3']);});
test('strict pilot lost response after actual write recovers prefix but never writes next',async()=>{const j=ranked(),a=service({fault:'after'});await runStrict(j,a,noop,{maxWrites:1,exclusive:true});assert.deepEqual(a.writes,['3']);assert.equal(j.items[0].state,'verified');assert.equal(j.items[1].state,'pending');});
test('strict pilot lost response before actual write leaves uncertain, no replay on resume',async()=>{const j=ranked(),a=service({fault:'before'});await runStrict(j,a,noop,{maxWrites:1,exclusive:true});assert.equal(j.items[0].state,'uncertain');await runStrict(j,a,noop,{maxWrites:1,exclusive:true});assert.deepEqual(a.writes,['3']);});
test('ordinary pilot stops on uncertain write without trying remaining items',async()=>{const j=collection(),a=service({fault:'after'});await runQueue(j,a,noop,{maxWrites:1});assert.deepEqual(a.writes,['1']);assert.equal(j.items[0].state,'uncertain');assert.equal(j.items[1].state,'pending');});
test('a pre-send silent stop withdraws persisted strict intent instead of locking plan',async()=>{const j=ranked(),a=service();a.prepare=noop;a.commit=async()=>{throw new SilentStop('静默确认失效');};await assert.rejects(runStrict(j,a,noop,{maxWrites:1,exclusive:true}),SilentStop);assert.equal(j.items[0].state,'pending');assert.equal(j.items[0].attempts,0);assert.equal(j.history.at(-1).event,'intent-withdrawn');assert.equal(a.writes.length,0);});
test('invalid pilot maximum rejected before any reads or submissions',async()=>{const a=service();for(const maxWrites of [0,-1,NaN,1.5,'1']){await assert.rejects(runStrict(ranked(),a,noop,{maxWrites}),/maxWrites/);await assert.rejects(runQueue(collection(),a,noop,{maxWrites}),/maxWrites/);}assert.equal(a.checks.length,0);assert.equal(a.writes.length,0);});

test('an authorized retry reconciles a late first submission without clicking again', async () => {
  const job = ranked();
  const adapter = service({fault:'before'});
  await runStrict(job, adapter, noop, {maxWrites:1});
  const item = job.items[0];
  authorizeRankedRetry(job, await adapter.snapshotOrdered(), item.id);
  assert.equal(item.state, 'pending');
  const contains = adapter.contains.bind(adapter);
  adapter.contains = async (target, id) => {
    if (id === item.id) adapter.members.push(id);
    return contains(target, id);
  };
  await runStrict(job, adapter, noop, {maxWrites:1});
  assert.deepEqual(job.items.map(i => i.state), ['verified','pending','pending']);
  assert.deepEqual(adapter.writes, [item.id]);
});

test('retry authorization cannot adopt a member without an outstanding intent', async () => {
  const job = ranked();
  const adapter = service();
  adapter.prepare = noop;
  adapter.commit = async () => { throw new SilentStop('静默确认失效'); };
  await assert.rejects(runStrict(job, adapter, noop), SilentStop);
  const item = job.items[0];
  item.state = 'failed';
  authorizeRankedRetry(job, await adapter.snapshotOrdered(), item.id);
  adapter.members.push(item.id);
  await assert.rejects(runStrict(job, adapter, noop), /没有本次写入意图/);
  assert.equal(item.attempts, 0);
  assert.deepEqual(adapter.writes, []);
});

test('strict queue saves the native click before reading a lost receipt', async () => {
  const job = ranked();
  const fake = service();
  const adapter = new BrowserAdapter();
  adapter.owner = 'me';
  grant(adapter.silent);
  adapter.prepare = noop;
  adapter.snapshotOrdered = fake.snapshotOrdered;
  adapter.contains = fake.contains;
  const states = [];
  adapter.op = async name => {
    if (name === 'dialog') return {submitted:true};
    assert.equal(name, 'receipt');
    assert.equal(states.at(-1), 'submitted');
    throw Error('receipt unavailable');
  };
  await runStrict(job, adapter, async () => { states.push(job.items[0].state); }, {maxWrites:1});
  assert.deepEqual([...new Set(states)], ['pending','sending','submitted','uncertain']);
});

test('a hung browser script has a bounded submit deadline and a report diagnostic', async () => {
  const previous = globalThis.chrome;
  try {
    globalThis.chrome = {scripting:{executeScript:() => new Promise(() => {})}};
    const adapter = new BrowserAdapter();
    await assert.rejects(adapter.inspect('dialog', {commit:true}, 25), /提交.*超时/);
    assert.deepEqual({op:adapter.lastDiagnostic.op, commit:adapter.lastDiagnostic.commit, code:adapter.lastDiagnostic.code},
      {op:'dialog', commit:true, code:'timeout'});
  } finally {
    globalThis.chrome = previous;
  }
});

// Tiny DOM double for exact production inspectPage branches, not browser layout or genuine Douban HTML.
function mockForm({broadcast='on',label='同步到动态',flip=false}={}){
 let clicks=0,targetClicks=0;const node=(x={})=>({isConnected:true,disabled:false,getClientRects:()=>[{}],getAttribute:()=>null,closest:()=>null,...x});
 const control=node({tagName:'INPUT',name:'broadcast',checked:broadcast==='on',labels:[{textContent:label}]});
 const target=node({tagName:'INPUT',name:'dl_id',value:'42',type:'radio',checked:false,click(){targetClicks++;this.checked=true;if(flip)control.checked=true;}});
 const comment=node({maxLength:-1,readOnly:false,value:'',dispatchEvent(){}}),submit=node({type:'submit',textContent:'确定',click(){clicks++;}});
 const form=node({action:'https://www.douban.com/',method:'post',contains:()=>true,querySelectorAll:s=>({
   'input[name="dl_id"]':[target], 'input[name="dl_id"]:checked':target.checked?[target]:[],
   'textarea[name="comment"],input[name="comment"],textarea[name="desc"]':[comment],
   'button[type="submit"],input[type="submit"],button:not([type])':[submit],
   'input[type=checkbox],input[type=radio],[role=switch]':broadcast==='none'?[target]:[target,control]
 }[s]||[])});
 const doc={title:'fixture',querySelector:()=>null,querySelectorAll:s=>s.includes('top-nav-info')?[{href:'https://www.douban.com/people/me/'}]:s.includes('dui-dialog')?[form]:[]};
 const old=Object.fromEntries(['document','location','getComputedStyle'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
 Object.assign(globalThis,{document:doc,location:new URL(subjectUrl('1')),getComputedStyle:()=>({visibility:'visible'})});
 try{const out=inspectPage('dialog',{id:'1',target:'42',owner:'me',note:'test',commit:true});return {out,clicks,targetClicks,broadcast:control.checked};}finally{for(const [k,v] of Object.entries(old))if(v)Object.defineProperty(globalThis,k,v);else delete globalThis[k];}
}
test('explicit enabled broadcast control blocks before any target/submit click',()=>{const r=mockForm();assert.equal(r.out.code,'silent');assert.equal(r.clicks,0);assert.equal(r.targetClicks,0);});
test('disabled or absent broadcast control is not modified or claimed as proof',()=>{for(const broadcast of ['off','none']){const r=mockForm({broadcast});assert.equal(r.out.submitted,true);assert.equal(r.clicks,1);assert.equal(r.broadcast,false);assert.equal('silentVerified' in r.out,false);}});
test('ambiguous negative broadcast label stops instead of guessing polarity',()=>{const r=mockForm({broadcast:'off',label:'不同步到动态'});assert.equal(r.out.code,'silent');assert.equal(r.targetClicks,0);});
test('broadcast control enabled by target change blocks submit, does not certify not-sent',()=>{const r=mockForm({broadcast:'off',flip:true});assert.equal(r.targetClicks,1);assert.equal(r.clicks,0);assert.equal(r.out.code,'structure');});

test('noteFor defaults to clean #rank format, preserves explicit styles and ties break by popularity', async () => {
  const {noteFor, buildQueue, match} = await import('../src/core.js');
  const row = {rank:'2', artist:'Kendrick Lamar', title:'Mr. Morale & The Big Steppers', year:'2022', edition:'', note:'', key:'r2'};
  assert.equal(noteFor(row), '#2');
  assert.equal(noteFor({...row, note:'Pitchfork #2'}), '#2 | Pitchfork #2');
  assert.equal(noteFor(row, {commentStyle:'full'}), '#2 | Kendrick Lamar — Mr. Morale & The Big Steppers');
  assert.equal(noteFor(row, {commentStyle:'note-only'}), '');
  assert.equal(noteFor({...row, note:'Custom'}, {commentStyle:'note-only'}), 'Custom');
  const candA = {id:'35900154', url:subjectUrl('35900154'), artist:row.artist, title:row.title, year:'2022', edition:'专辑 / 数字(Digital)', albumType:'专辑', ratingCount:33, versionGroup:null, source:'detail'};
  const candB = {id:'35874188', url:subjectUrl('35874188'), artist:row.artist, title:row.title, year:'2022', edition:'专辑 / 数字(Digital)', albumType:'专辑', ratingCount:10402, versionGroup:null, source:'detail'};
  const m = match(row, [candA, candB]);
  assert.equal(m.selected, null);
  assert.equal(m.searchState, 'review');
  assert.equal(m.candidates[0].id, '35874188');
  const ranked = newStrictJob([{...row, rank:'1', key:'r1', candidates:m.candidates, selected:'35874188', searchState:'manual'}], {target:'42', mode:'live', displayOrder:'newest', commentStyle:'rank'});
  assert.equal(ranked.items[0].note, '#1');
  const col = buildQueue([{...row, candidates:m.candidates, selected:'35874188', searchState:'manual'}], {commentStyle:'note-only'});
  assert.equal(col[0].note, '');
});

test('BrowserAdapter.reveal focuses existing tab, recovers stale tab, and opens Douban fallback', async () => {
  const prev = globalThis.chrome;
  const created = [];
  const updated = [];
  try {
    const a = new BrowserAdapter();
    globalThis.chrome = {
      tabs: {
        update: async (id, opts) => { updated.push([id, opts]); return {id, windowId: 7}; },
        create: async opts => { created.push(opts); return {id: 99}; },
      },
      windows: { update: async () => {} },
    };
    const r1 = await a.reveal('https://www.douban.com/doulist/42/');
    assert.equal(r1.opened, 'new-tab');
    assert.equal(created[0].url, 'https://www.douban.com/doulist/42/');
    a.tab = 12;
    const r2 = await a.reveal('https://www.douban.com/doulist/42/');
    assert.equal(r2.opened, 'existing-tab');
    assert.equal(updated[0][0], 12);
    globalThis.chrome.tabs.update = async () => { throw Error('No tab with id'); };
    const r3 = await a.reveal('https://www.douban.com/mine/');
    assert.equal(r3.opened, 'new-tab');
    assert.equal(a.tab, null);
    assert.equal(created[1].url, 'https://www.douban.com/mine/');
    await assert.rejects(a.reveal('https://evil.example/'), /不允许打开非豆瓣/);
  } finally {
    globalThis.chrome = prev;
  }
});

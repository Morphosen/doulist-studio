// Minimal JS DOM/event harness testing actual app.js live workflow, repair, and silent preflight.
import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {idbDouble} from './helpers/idb-double.js';import {openDriver,decodeWorkspace} from '../src/repository.js';
const fixture=JSON.parse(fs.readFileSync(new URL('../examples/fixture.json',import.meta.url),'utf8'));
const markup=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
class Node {constructor(tag='div'){this.tagName=tag.toUpperCase();this.children=[];this.events={};this.value='';this.textContent='';this.disabled=false;}append(...a){this.children.push(...a);}replaceChildren(...a){this.children=a;}setAttribute(){}addEventListener(k,fn){this.events[k]=fn;}click(){return this.onclick?.()??this.events.click?.({target:this});}}
function all(e){return [e,...e.children.flatMap(x=>x instanceof Node?all(x):[])];}
test('actual app.js event wiring: live 2-item parse, search, strict reverse, repair, resume (mock site + JS harness)',async()=>{
 const {BrowserAdapter}=await import('../src/site.js'),{TrafficGate}=await import('../src/traffic.js'),{subjectUrl,musicSearchUrl}=await import('../src/core.js');
 const nodes=new Map([...markup.matchAll(/id="([^"]+)"/g)].map(x=>[x[1],new Node()]));const get=id=>{assert.ok(nodes.has(id),'missing HTML ID '+id);return nodes.get(id);};
 const {factory}=idbDouble();const db=await openDriver(factory);let disk=null;const refresh=async()=>disk=decodeWorkspace((await db.read()).records);
 let members=[];
 const alt='37039475';
 const sampleCandidates={
  'Diamond Jubilee':fixture[0].candidates.filter(c=>c.id===fixture[0].expected).map(c=>({...c,source:'detail',albumType:'专辑'})),
  'BRAT':fixture[1].candidates.filter(c=>[fixture[1].expected,alt].includes(c.id)).map(c=>({...c,source:'detail',albumType:'专辑'})),
 };
 const original={navigate:BrowserAdapter.prototype.navigate,inspect:BrowserAdapter.prototype.inspect,reveal:BrowserAdapter.prototype.reveal,before:TrafficGate.prototype.before};
 const revealed=[];
 BrowserAdapter.prototype.reveal=async (url, options)=>{revealed.push({url,options});return {opened:'new-tab'};};
 BrowserAdapter.prototype.navigate=async function(u){this._navUrl=u;};
 TrafficGate.prototype.before=async()=>{};
 BrowserAdapter.prototype.inspect=async function(op,args){
  if(op==='search'){
   if(args.query.includes('Diamond Jubilee'))return {ids:[fixture[0].expected],truncated:false};
   return {ids:[fixture[1].expected,alt],truncated:false};
  }
  if(op==='detail'){
   return [...sampleCandidates['Diamond Jubilee'],...sampleCandidates['BRAT']].find(c=>c.id===args.id);
  }
  if(op==='list')return {owner:'me',count:members.length,ids:[...members].reverse(),rows:members.length,rowKeys:[...members].reverse().map(x=>subjectUrl(x).replace(/\/$/,'')),recognized:members.length>0,empty:members.length===0,chronological:true,musicRows:true,next:null,title:'test'};
  if(op==='open-dialog')return {opened:true};
  if(op==='dialog'){if(!args.commit)return {ready:true};assert.equal(args.owner,'me');members.push(args.id);return {submitted:true};}
  if(op==='receipt')return {errors:[]};
  throw Error('unexpected op '+op);
 };
 const old={document:globalThis.document,chrome:globalThis.chrome,fetch:globalThis.fetch,confirm:globalThis.confirm,indexedDB:globalThis.indexedDB};const nav=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 Object.assign(globalThis,{indexedDB:factory,document:{getElementById:get,createElement:t=>new Node(t)},chrome:{runtime:{getURL:p=>p},storage:{local:{get:async()=>({}),set:async()=>{}}}},confirm:()=>true});Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks:{request:async(_n,_o,fn)=>fn({})}}});
 try{
  await import('../src/app.js');
  for(let i=0;i<100&&get('status').textContent!=='准备就绪';i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(get('status').textContent,'准备就绪');
  get('text').value='1. Cindy Lee — Diamond Jubilee (2024)\n2. Charli XCX — BRAT (2024)';
  get('target').value='42';
  await get('parse').click();
  assert.equal(get('reveal').textContent,'查看豆瓣音乐页');
  await get('reveal').click();
  assert.deepEqual(revealed.at(-1),{url:musicSearchUrl('Cindy Lee Diamond Jubilee'),options:{musicOnly:true}});
  await get('search').click();
  await refresh();
  assert.equal(disk.rows.filter(r=>r.selected).length,2);
  await get('reveal').click();
  assert.deepEqual(revealed.at(-1),{url:subjectUrl(fixture[0].expected),options:{musicOnly:true}});
  await get('plan').click();
  assert.equal(get('reveal').textContent,'查看执行用豆瓣页');
  await get('reveal').click();
  assert.deepEqual(revealed.at(-1),{url:'https://www.douban.com/doulist/42/',options:{musicOnly:false}});
  await refresh();
  assert.equal(disk.job.items[0].rank,'2');
  assert.equal(disk.job.items[0].note,'#2');
  get('silentAccount').value='me';get('silentConfirmed').checked=true;get('silentMode').value='batch';get('silentTested').checked=true;
  await get('run').click();
  await refresh();
  assert.equal(disk.job.audit.orderOK,true);
  assert.deepEqual(members,[fixture[1].expected,fixture[0].expected]);
  const before=disk.job.items.map(x=>x.attempts);
  get('silentAccount').value='me';get('silentConfirmed').checked=true;get('silentMode').value='batch';get('silentTested').checked=true;
  await get('run').click();
  await refresh();
  assert.deepEqual(disk.job.items.map(x=>x.attempts),before);
  let panel=all(get('repairPanel'));
  panel.find(x=>x.placeholder?.startsWith('要替换')).value='2';
  panel.find(x=>x.placeholder==='正确豆瓣条目 URL').value=subjectUrl(alt);
  await panel.find(x=>x.textContent==='预览最小修复方案').click();
  await refresh();
  assert.ok(disk.job.repair);
  members=members.filter(id=>!disk.job.repair.remove.includes(id));
  await all(get('repairPanel')).find(x=>x.textContent==='核验手动修复并更新计划').click();
  await refresh();
  assert.equal(disk.job.repair,null);
  assert.equal(disk.rows.find(x=>x.rank==='2').selected,alt);
  get('silentAccount').value='me';get('silentConfirmed').checked=true;get('silentMode').value='batch';get('silentTested').checked=true;
  await get('run').click();
  await refresh();
  assert.equal(disk.job.audit.orderOK,true);
  assert.ok(members.includes(alt));
 }finally{BrowserAdapter.prototype.navigate=original.navigate;BrowserAdapter.prototype.inspect=original.inspect;BrowserAdapter.prototype.reveal=original.reveal;TrafficGate.prototype.before=original.before;Object.assign(globalThis,old);if(nav)Object.defineProperty(globalThis,'navigator',nav);else delete globalThis.navigator;}
});

test('actual app.js live preflight and one-item pilot, no consent on resume (mock site + JS harness)',async()=>{
 const {BrowserAdapter}=await import('../src/site.js'),{TrafficGate}=await import('../src/traffic.js'),{blank}=await import('../src/store.js'),{newStrictJob}=await import('../src/strict.js'),{subjectUrl}=await import('../src/core.js');
 const nodes=new Map([...markup.matchAll(/id="([^"]+)"/g)].map(x=>[x[1],new Node()]));const get=id=>{assert.ok(nodes.has(id));return nodes.get(id);};
 const {factory}=idbDouble(),db=await openDriver(factory);const s=blank();s.mode='live';s.target='42';s.rows=['1','2'].map((id,k)=>({rank:id,key:'r'+id,artist:'Band',title:'Record '+id,year:'2000',edition:'',note:'',raw:'example',selected:id,searchState:'manual',candidates:[{id,url:subjectUrl(id),title:'Record '+id,artist:'Band',year:'2000',albumType:'Album',edition:'CD',source:'detail'}]}));s.job=newStrictJob(s.rows,{target:'42',mode:'live',displayOrder:'newest'});
 let navs=0,commits=[],members=[];const original={navigate:BrowserAdapter.prototype.navigate,inspect:BrowserAdapter.prototype.inspect,before:TrafficGate.prototype.before};
 BrowserAdapter.prototype.navigate=async()=>{navs++;};TrafficGate.prototype.before=async()=>{};
 BrowserAdapter.prototype.inspect=async function(op,args){if(op==='list')return {owner:'me',count:members.length,ids:[...members].reverse(),rows:members.length,rowKeys:[...members].reverse().map(x=>subjectUrl(x).replace(/\/$/,'')),recognized:members.length>0,empty:members.length===0,chronological:true,musicRows:true,next:null,title:'test'};if(op==='detail')return s.rows.find(x=>x.selected===args.id).candidates[0];if(op==='open-dialog')return {opened:true};if(op==='dialog'){if(!args.commit)return {ready:true};assert.equal(args.owner,'me');commits.push(args.id);members.push(args.id);return {submitted:true};}if(op==='receipt')return {errors:[]};throw Error('unexpected op '+op);};
 const old={document:globalThis.document,chrome:globalThis.chrome,fetch:globalThis.fetch,confirm:globalThis.confirm,indexedDB:globalThis.indexedDB};const nav=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 Object.assign(globalThis,{indexedDB:factory,document:{getElementById:get,createElement:t=>new Node(t)},chrome:{runtime:{getURL:p=>p},storage:{local:{get:async()=>({'doulist-workspace-v1':s}),set:async()=>{}}}},confirm:()=>true});Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks:{request:async(_n,_o,fn)=>fn({})}}});
 try{await import('../src/app.js?live-v018');for(let i=0;i<100&&!get('status').textContent.startsWith('已恢复');i++)await new Promise(r=>setTimeout(r,5));assert.match(get('status').textContent,/已恢复/);assert.equal(get('silentPanel').hidden,false);assert.equal(get('silentMode').value,'pilot');await get('run').click();assert.equal(navs,0);assert.match(get('status').textContent,/关闭.*动态/);
 get('silentAccount').value='me';get('silentConfirmed').checked=true;get('silentMode').value='batch';await get('run').click();assert.equal(navs,0);assert.match(get('status').textContent,/测试|检查/);
 get('silentConfirmed').checked=true;get('fastMode').checked=true;await get('run').click();assert.deepEqual(commits,['2']);assert.match(get('status').textContent,/单条试运行结束/);assert.match(get('status').textContent,/未自动核验动态/);const disk=decodeWorkspace((await db.read()).records);assert.deepEqual(disk.job.items.map(x=>x.state),['verified','pending']);assert.equal(get('silentConfirmed').checked,false);assert.equal(get('silentTested').checked,false);assert.equal(get('silentMode').value,'pilot');const prev=navs;await get('run').click();assert.equal(navs,prev);assert.deepEqual(commits,['2']);
 }finally{BrowserAdapter.prototype.navigate=original.navigate;BrowserAdapter.prototype.inspect=original.inspect;TrafficGate.prototype.before=original.before;Object.assign(globalThis,old);if(nav)Object.defineProperty(globalThis,'navigator',nav);else delete globalThis.navigator;}
});

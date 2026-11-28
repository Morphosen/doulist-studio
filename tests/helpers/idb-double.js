// Deliberately small event-driven transaction double for this project's IndexedDB API subset.
// Not a browser, not a standards-conformance implementation. Tests assert app protocol, not actual disk durability.
export function idbDouble(){
 const databases=new Map(),control={failStore:null,failAfterCommit:false,commits:[],databases};
 const factory={open(name){const request={};setImmediate(()=>{let disk=databases.get(name);const fresh=!disk;if(!disk){disk={stores:new Map(),tail:Promise.resolve()};databases.set(name,disk);}const db={objectStoreNames:{contains:n=>disk.stores.has(n)},createObjectStore(n,{keyPath}){disk.stores.set(n,{keyPath,values:new Map()});},close(){},transaction(names,mode='readonly',options={}){
  names=typeof names==='string'?[names]:names;const t={error:null,mode,options};let local,queue=[],active=false,ended=false,scheduled=false,release;
  const done=new Promise(r=>release=r);const prior=disk.tail;disk.tail=prior.catch(()=>{}).then(()=>done);
  function abort(e){if(ended)return;ended=true;t.error=e||Error('AbortError');setImmediate(()=>{t.onabort?.();release();});}
  t.abort=()=>abort();
  function pump(){if(!active||ended||scheduled)return;scheduled=true;setImmediate(()=>{scheduled=false;if(ended)return;if(queue.length){const {req,fn,store,write}=queue.shift();try{if(write&&control.failStore===store){control.failStore=null;throw Error('injected storage failure '+store);}req.result=fn();req.onsuccess?.();}catch(e){req.error=e;abort(e);}pump();return;}
    ended=true;if(mode==='readwrite'){for(const n of names)disk.stores.set(n,local.get(n));control.commits.push({names,options});if(control.failAfterCommit){control.failAfterCommit=false;t.error=Error('injected lost commit acknowledgment');t.onabort?.();release();return;}}t.oncomplete?.();release();});}
  function request(store,fn,write=false){if(ended)throw Error('TransactionInactiveError');const req={};queue.push({req,fn,store,write});pump();return req;}
  t.objectStore=n=>{if(!names.includes(n))throw Error('NotFoundError');const data=()=>local.get(n);return {get:k=>request(n,()=>structuredClone(data().values.get(k))),getAll:()=>request(n,()=>structuredClone([...data().values.values()])),put:v=>request(n,()=>{const x=structuredClone(v);data().values.set(x[data().keyPath],x);return x[data().keyPath];},true),add:v=>request(n,()=>{const x=structuredClone(v),k=x[data().keyPath];if(data().values.has(k))throw Error('ConstraintError');data().values.set(k,x);return k;},true),delete:k=>request(n,()=>data().values.delete(k),true)};};
  prior.then(()=>{if(ended)return;local=new Map(names.map(n=>[n,structuredClone(disk.stores.get(n))]));active=true;pump();});return t;
 }};request.result=db;if(fresh)request.onupgradeneeded?.();request.onsuccess?.();});return request;}};return {factory,control};
}

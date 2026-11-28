// Efficient atomic model used only for scale experiments; not IndexedDB/disk timing.
export function memoryDriver(){let head=null,records=new Map(),traffic=null;const journal=new Map(),archives=new Map();const clone=x=>structuredClone(x);return {
 async read(){return {head:clone(head),records:clone([...records.values()])};},
 async commit(c){if(JSON.stringify(c.expected)!==JSON.stringify(head))throw Error('CAS conflict');if(c.journal&&journal.has(c.journal.id)||c.archive&&archives.has(c.archive.id))throw Error('duplicate immutable event');for(const k of c.deletes)records.delete(k);for(const p of c.puts)records.set(p.key,clone(p));if(c.journal)journal.set(c.journal.id,clone(c.journal));if(c.archive)archives.set(c.archive.id,clone(c.archive));if(c.traffic!==undefined)traffic=clone(c.traffic);head=clone(c.head);},
 async trafficRead(){return clone(traffic);},async trafficWrite(x,expected){if(JSON.stringify(expected)!==JSON.stringify(traffic))throw Error('CAS conflict');traffic=clone(x);},
 async exportLocal(){return {head:clone(head),journal:clone([...journal.values()]),archives:clone([...archives.values()])};}
};}

// Pure dry-run planner, NOT a Douban mutation adapter.
// current and desired: unique IDs, chronological addition order (oldest -> newest).
// managed: IDs proven safe and authorized to remove; never infer ownership from presence.
export function planAppendRepair(current, desired, managed) {
  for (const a of [current, desired]) {
    if (!Array.isArray(a) || a.some(x => typeof x !== 'string' || !x) || new Set(a).size !== a.length) {
      throw Error('invalid or duplicate IDs');
    }
  }
  if (!(managed instanceof Set)) throw Error('explicit removal allowlist required');

  let k = 0;
  for (const id of current) {
    if (id === desired[k]) k++;
  }
  const keep = desired.slice(0, k);
  const preserved = new Set(keep);
  const remove = current.filter(id => !preserved.has(id));
  const blocked = remove.filter(id => !managed.has(id));
  const append = desired.slice(k);

  return {
    keep,
    remove,
    append,
    blocked,
    feasible: !blocked.length,
    operations: remove.length + append.length,
  };
}

export function simulateRepair(current, p) {
  if (!p.feasible) throw Error('protected members would be removed');
  const remove = new Set(p.remove);
  const a = current.filter(x => !remove.has(x));
  for (const x of p.append) {
    if (a.includes(x)) throw Error('duplicate append');
    a.push(x);
  }
  return a;
}

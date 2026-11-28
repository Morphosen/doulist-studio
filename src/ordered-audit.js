// Offline validation; observed must be an authoritative complete ordered snapshot.
export function auditOrder(expected, observed, { complete = false, sortConfirmed = false } = {}) {
  if (!complete || !sortConfirmed) {
    return { status: 'unknown', reason: '完整性或排序语义未确认' };
  }
  const exp = expected.map(x => x.id);
  const act = observed.map(x => x.id);
  const ex = new Set(exp);
  const ac = new Set(act);

  const duplicates = a => {
    const seen = new Set();
    const dups = new Set();
    for (const x of a) {
      if (seen.has(x)) dups.add(x);
      seen.add(x);
    }
    return [...dups];
  };

  const expectedDuplicates = duplicates(exp);
  const observedDuplicates = duplicates(act);
  const missing = exp.filter(x => !ac.has(x));
  const extra = act.filter(x => !ex.has(x));
  const orderOK = exp.length === act.length && exp.every((x, i) => x === act[i]);
  const pos = observed.findIndex((x, i) => x.id !== exp[i]);
  const firstMismatch = orderOK ? null : pos < 0 ? observed.length + 1 : pos + 1;

  const noteById = new Map(observed.map(x => [x.id, x.note]));
  const noteUnknown = expected.filter(x => ac.has(x.id) && typeof noteById.get(x.id) !== 'string').map(x => x.id);
  const noteMismatch = expected
    .filter(x => ac.has(x.id) && typeof noteById.get(x.id) === 'string' && x.note !== noteById.get(x.id))
    .map(x => x.id);
  const membershipOK = !missing.length && !extra.length && !expectedDuplicates.length && !observedDuplicates.length;
  const status =
    membershipOK && orderOK && !noteMismatch.length && !noteUnknown.length
      ? 'verified'
      : !membershipOK || !orderOK || noteMismatch.length
        ? 'mismatch'
        : 'unknown';

  return {
    status,
    membershipOK,
    orderOK,
    firstMismatch,
    missing,
    extra,
    expectedDuplicates,
    observedDuplicates,
    noteUnknown,
    noteMismatch,
  };
}

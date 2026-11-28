// Optional snapshot reuse is only for an exclusive, single-editor session.
// It never replaces post-commit observation or recovery observation.
export function sessionAdapter(base, target, initial, { blockSize = 25 } = {}) {
  if (!Number.isSafeInteger(blockSize) || blockSize < 1 || blockSize > 100) throw Error('invalid blockSize');
  if (
    !initial?.complete ||
    !initial.owner ||
    !Array.isArray(initial.ids) ||
    new Set(initial.ids).size !== initial.ids.length ||
    (initial.target && initial.target !== target)
  ) {
    throw Error('快速模式要求完整初始豆列及登录账户');
  }

  let known = new Set(initial.ids);
  let remaining = blockSize;
  const owner = initial.owner;

  const refresh = async () => {
    const s = await base.snapshot(target);
    if (
      !s.complete ||
      s.owner !== owner ||
      !Array.isArray(s.ids) ||
      new Set(s.ids).size !== s.ids.length ||
      (s.target && s.target !== target)
    ) {
      throw Error('快速模式快照不完整或账户变化');
    }
    known = new Set(s.ids);
    remaining = blockSize;
  };

  const guard = t => {
    if (t !== target) throw Error('快速模式目标变化');
  };

  return {
    async before(t, id) {
      guard(t);
      if (!remaining) await refresh();
      remaining--;
      return known.has(id) ? 'present' : 'absent';
    },
    async contains(t, id) {
      guard(t);
      const v = await base.contains(t, id);
      if (v === 'present') known.add(id);
      else if (v === 'absent') known.delete(id);
      return v;
    },
    async after(t, id) {
      guard(t);
      const v = await (base.verifyMember ? base.verifyMember(t, id) : base.contains(t, id));
      if (v === 'present') known.add(id);
      else if (v === 'absent') known.delete(id);
      return v;
    },
    async prepare(t, item) {
      guard(t);
      return base.prepare(t, item);
    },
    async commit(t, item, options) {
      guard(t);
      return base.commit(t, item, options);
    },
  };
}

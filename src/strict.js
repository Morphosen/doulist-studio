// Strict ranked imports. The canonical storage order is oldest -> newest.
// No remote deletion capability: repair is a two-phase, user-mediated workflow.
import { subjectId, noteFor, freezeIdentity } from './core.js';
import { planAppendRepair } from './repair.js';
import { auditOrder } from './ordered-audit.js';

export const PLAN_VERSION = 5;
const equal = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const unique = a => new Set(a).size === a.length;
const uncertain = i => ['sending', 'submitted', 'uncertain'].includes(i.state);

export function strictItems(rows, displayOrder, mode = 'live', { commentStyle = 'rank' } = {}) {
  if (!['oldest', 'newest'].includes(displayOrder)) {
    throw Error('请选择希望浏览榜单的添加时间视图');
  }
  if (!rows.length) throw Error('没有榜单');

  const rank = new Set();
  const ids = new Set();
  const keys = new Set();
  const items = [];

  for (const r of rows) {
    if (!/^[1-9]\d*$/.test(r.rank) || !Number.isSafeInteger(Number(r.rank)) || rank.has(Number(r.rank))) {
      throw Error(`排名无效或重复：${r.rank}`);
    }
    rank.add(Number(r.rank));
    if (!r.key || keys.has(r.key)) throw Error('源记录键重复');
    keys.add(r.key);

    const c = r.candidates.find(c => c.id === r.selected && subjectId(c.url) === c.id);
    if (!c || r.parseIssue || !['manual', 'preselected'].includes(r.searchState)) {
      throw Error(`#${r.rank} 尚未完成审核；严格模式不允许遗漏`);
    }
    if (mode === 'live' && (!freezeIdentity(c) || c.source === 'version-summary')) {
      throw Error(`#${r.rank} 需要完整详情后重新确认`);
    }
    if (ids.has(c.id)) throw Error(`#${r.rank} 与其他排名匹配到同一条目 ${c.id}，请复核`);
    ids.add(c.id);

    items.push({
      id: c.id,
      url: c.url,
      title: r.title,
      artist: r.artist,
      rank: r.rank,
      note: noteFor(r, { commentStyle }),
      identity: freezeIdentity(c, { allowFixture: mode === 'demo' }),
      matchedTitle: c.title,
      matchedArtist: c.artist,
      rows: [r.key],
      state: 'pending',
      attempts: 0,
    });
  }

  items.sort((a, b) => Number(a.rank) - Number(b.rank));
  if (items.some((x, i) => Number(x.rank) !== i + 1)) {
    throw Error('严格榜单要求排名完整覆盖 1…N；请补齐缺失或纠正编号');
  }
  if (displayOrder === 'newest') items.reverse();
  return items;
}

export function newStrictJob(rows, { target, mode = 'live', displayOrder, commentStyle = 'rank' }) {
  return {
    target,
    mode,
    policy: 'ranked',
    planVersion: PLAN_VERSION,
    displayOrder,
    commentStyle,
    owner: null,
    baseline: null,
    items: strictItems(rows, displayOrder, mode, { commentStyle }),
    history: [],
    repair: null,
    createdAt: new Date().toISOString(),
  };
}

function checkJob(j, { readOnly = false } = {}) {
  if (
    !j ||
    !['live', 'demo'].includes(j.mode) ||
    !/^\d+$/.test(j.target) ||
    !Array.isArray(j.history) ||
    !Array.isArray(j.items) ||
    !(j.baseline === null || (Array.isArray(j.baseline) && j.baseline.length === 0 && j.owner)) ||
    j.items.some(
      i =>
        !['pending', 'sending', 'submitted', 'uncertain', 'failed', 'verified'].includes(i.state) ||
        !Number.isSafeInteger(i.attempts) ||
        i.attempts < 0
    )
  ) {
    throw Error('严格计划状态或基线无效');
  }
  if (
    j.policy !== 'ranked' ||
    (readOnly ? ![3, 4, PLAN_VERSION].includes(j.planVersion) : j.planVersion !== PLAN_VERSION) ||
    !['oldest', 'newest'].includes(j.displayOrder) ||
    !j.items.length ||
    !unique(j.items.map(i => i.id)) ||
    j.items.some((i, k) => subjectId(i.url) !== i.id || Number(i.rank) !== (j.displayOrder === 'oldest' ? k + 1 : j.items.length - k))
  ) {
    throw Error('严格计划结构无效或版本过旧');
  }
}

export function observedOrder(job, s) {
  if (
    !s?.complete ||
    !s.owner ||
    !Array.isArray(s.ids) ||
    s.total !== s.ids.length ||
    !unique(s.ids) ||
    s.ids.some(id => typeof id !== 'string' || !/^\d+$/.test(id))
  ) {
    throw Error('快照不完整、存在非音乐条目或重复项，不能证明排名');
  }
  if (s.target && s.target !== job.target) throw Error('快照目标与计划不一致');
  if (job.owner && job.owner !== s.owner) throw Error('登录账户与计划不一致');
  // The snapshot declares its observed direction; desired display direction is independent.
  if (!['oldest', 'newest'].includes(s.displayOrder)) throw Error('无法证明读取的是添加时间顺序');
  return s.displayOrder === 'newest' ? [...s.ids].reverse() : [...s.ids];
}

function record(j, event, extra = {}) {
  j.history.push({ at: new Date().toISOString(), event, ...extra });
}

function recoverableRetries(history) {
  const intents = new Map();
  const approved = new Set();
  for (const { event, id } of history) {
    if (event === 'repair-applied') {
      intents.clear();
      approved.clear();
    }
    if (event === 'intent') intents.set(id, (intents.get(id) || 0) + 1);
    if (event === 'intent-withdrawn') {
      const remaining = (intents.get(id) || 0) - 1;
      if (remaining > 0) intents.set(id, remaining);
      else {
        intents.delete(id);
        approved.delete(id);
      }
    }
    if (event === 'retry-authorized' && intents.get(id)) approved.add(id);
    if (event === 'observed' || event === 'settled-for-repair') {
      intents.delete(id);
      approved.delete(id);
    }
  }
  return approved;
}

export function canReleasePlan(j) {
  if (j.repair || !j.items.every(i => ['pending', 'failed'].includes(i.state) && i.attempts === 0)) {
    return false;
  }
  const intents = new Map();
  for (const h of j.history) {
    if (['observed', 'repair-applied', 'settled-for-repair'].includes(h.event)) return false;
    if (h.event === 'intent') intents.set(h.id, (intents.get(h.id) || 0) + 1);
    if (h.event === 'intent-withdrawn') {
      const n = intents.get(h.id) || 0;
      if (!n) return false;
      intents.set(h.id, n - 1);
    }
  }
  return [...intents.values()].every(n => n === 0);
}

export function strictAudit(j, s) {
  checkJob(j, { readOnly: true });
  const chronological = observedOrder(j, s);
  const entries = chronological.map(id => ({ id, note: s.notes?.[id] }));
  const result = auditOrder(j.items, entries, { complete: true, sortConfirmed: true });
  return {
    ...result,
    observedAt: new Date().toISOString(),
    noteStatus: result.noteMismatch.length
      ? 'mismatch'
      : result.noteUnknown.length || result.missing.length
        ? 'unknown'
        : 'verified',
    observedIds: chronological,
    observedDirection: s.displayOrder,
    firstMismatchRank: result.firstMismatch === null ? null : j.items[result.firstMismatch - 1]?.rank ?? null,
  };
}

// Reconcile only a durable, contiguous attempted prefix. Never silently adopt external additions.
export function reconcile(j, s) {
  checkJob(j);
  const a = observedOrder(j, s);
  const expected = j.items.map(i => i.id);
  if (j.baseline === null) {
    if (a.length) throw Error('首次严格导入要求空豆列；不会接管已有内容');
    j.baseline = [];
    j.owner = s.owner;
    record(j, 'baseline', { ids: [] });
  }
  if (!equal(a, expected.slice(0, a.length))) {
    throw Error('实际顺序不是计划的连续前缀；停止，请生成修复计划');
  }
  let recoverable;
  for (let k = 0; k < a.length; k++) {
    const i = j.items[k];
    const approvedRetry = i.state === 'pending' && i.attempts && (recoverable ??= recoverableRetries(j.history)).has(i.id);
    if (!i.attempts || (!uncertain(i) && i.state !== 'verified' && !approvedRetry)) {
      throw Error('发现没有本次写入意图的条目；停止以保护外部内容');
    }
  }
  for (let k = a.length; k < j.items.length; k++) {
    const i = j.items[k];
    if (['verified', 'existing'].includes(i.state) || (k > a.length && uncertain(i))) {
      throw Error('已核验条目缺失或后续存在不确定写入；停止，请修复');
    }
  }
  for (let k = 0; k < a.length; k++) {
    const i = j.items[k];
    if (i.state !== 'verified') record(j, 'observed', { id: i.id, recovered: true });
    i.state = 'verified';
    const observedNote = s.notes?.[i.id];
    i.message =
      typeof observedNote === 'string'
        ? observedNote === i.note
          ? '已观察到正确的添加顺序与评语'
          : '已观察到正确的添加顺序，但评语与计划不符'
        : '已观察到正确的添加顺序；备注未核验';
  }
  return a.length;
}

export function authorizeRankedRetry(job, snapshot, id) {
  const item = job.items.find(i => i.id === id);
  if (job.repair || !item || !(item.state === 'failed' || uncertain(item))) throw Error('该条目无法重试');
  const index = reconcile(job, snapshot);
  if (item.state === 'verified') return;
  if (job.items[index] !== item) throw Error('只能重试当前缺失的下一项');
  item.state = 'pending';
  item.message = '已核验缺失，等待重试';
  record(job, 'retry-authorized', { id });
}

export const orderedSnapshot = (a, target) => (a.snapshotOrdered ? a.snapshotOrdered(target) : a.snapshot(target));

export async function runStrict(
  j,
  a,
  save,
  { paused = () => false, delay = async () => {}, blockSize = 10, initial = null, exclusive = false, maxWrites = Infinity } = {}
) {
  const persist = async (...args) => {
    try {
      await save(...args);
    } catch (e) {
      throw Object.assign(Error(String(e.message || e)), { storageStop: true });
    }
  };
  if (maxWrites !== Infinity && (!Number.isSafeInteger(maxWrites) || maxWrites < 1)) throw Error('invalid maxWrites');
  let writes = 0;
  checkJob(j);
  if (j.repair) throw Error('修复计划尚未完成，禁止写入');
  if (!Number.isInteger(blockSize) || blockSize < 1) throw Error('invalid blockSize');

  const checkpoint = async (s, expected = null) => {
    j.audit = strictAudit(j, s);
    let n;
    try {
      n = reconcile(j, s);
      if (expected !== null && n !== expected) throw Error('检查点发现未预期的进度');
    } catch (e) {
      j.audit.reconcileError = e.message;
      e.auditConflict = true;
      await persist(j);
      throw e;
    }
    await persist(j);
    return n;
  };

  j.audit = null;
  await persist(j);
  let index = await checkpoint(initial || (await orderedSnapshot(a, j.target)));
  let lastCheckpoint = index;
  let stopped = false;
  let pilotCheckpoint = false;

  for (let k = index; k < j.items.length; k++) {
    const i = j.items[k];
    if (paused() || writes >= maxWrites || i.state === 'failed' || uncertain(i)) break;
    if (i.state !== 'pending') throw Error('无法识别的队列状态');
    let intent = false;
    try {
      // Default: use native contains before each submit. Exclusive opt-in uses the checked prefix as a session snapshot.
      const before = exclusive && !i.attempts ? 'absent' : await a.contains(j.target, i.id);
      if (before === 'present' && i.attempts && recoverableRetries(j.history).has(i.id)) {
        await checkpoint(await orderedSnapshot(a, j.target), k + 1);
        return j;
      }
      if (before !== 'absent') throw Error('待写入条目已存在或无法证明不存在；停止');

      const split = typeof a.prepare === 'function' && typeof a.commit === 'function';
      if (split) await a.prepare(j.target, i);
      if (paused()) break;

      i.state = 'sending';
      i.attempts++;
      i.message = '持久化写入意图';
      record(j, 'intent', { id: i.id, rank: i.rank });
      await persist(j, { itemIndex: k });
      intent = true;

      if (paused()) {
        i.state = 'pending';
        i.attempts--;
        record(j, 'intent-withdrawn', { id: i.id, rank: i.rank });
        i.message = '发送前暂停';
        await persist(j, { itemIndex: k });
        break;
      }

      const markSubmitted = async () => {
        if (i.state === 'submitted') return;
        i.state = 'submitted';
        i.message = '已点击提交，等待豆列核验';
        await persist(j, { itemIndex: k });
      };
      writes++;
      if (split) await a.commit(j.target, i, { onClick: markSubmitted });
      else await a.add(j.target, i);
      await markSubmitted();
      await delay();

      // Reuse the full ordered checkpoint as independent confirmation on block boundaries and final item.
      if ((k + 1) % blockSize === 0 || k + 1 === j.items.length || writes >= maxWrites) {
        const snap = await orderedSnapshot(a, j.target);
        await checkpoint(snap, k + 1);
        lastCheckpoint = k + 1;
        pilotCheckpoint = writes >= maxWrites;
      } else {
        const v = await (a.verifyMember ? a.verifyMember(j.target, i.id) : a.contains(j.target, i.id));
        if (v !== 'present') throw Error('提交后成员状态不确定');
        i.state = 'verified';
        i.message = '成员已核验，等待顺序检查点';
        record(j, 'observed', { id: i.id });
        await persist(j, { itemIndex: k });
      }
    } catch (e) {
      if (e.storageStop || (e.auditConflict && !intent)) throw e;
      const withdrawn = intent && i.state === 'sending' && e.notSent === true;
      const notSent = (!intent && (e.trafficStop || e.networkHalt)) || withdrawn;
      if (withdrawn) {
        i.attempts--;
        record(j, 'intent-withdrawn', { id: i.id, rank: i.rank });
      }
      const provenMember = intent && e.auditConflict && j.audit?.observedIds?.includes(i.id);
      i.state = provenMember ? 'verified' : notSent ? 'pending' : intent ? 'uncertain' : 'failed';
      if (provenMember) record(j, 'observed', { id: i.id, orderConflict: true });
      i.message = String(e.message || e);
      await persist(j, { itemIndex: k });
      if (e.trafficStop || e.networkHalt || e.auditConflict || e.identityStop) {
        stopped = true;
        throw e;
      }
      break;
    }
    await delay();
  }

  if (!stopped && !paused() && !pilotCheckpoint && (lastCheckpoint !== j.items.length || j.items.some(uncertain))) {
    await checkpoint(await orderedSnapshot(a, j.target));
  }
  return j;
}

// User explicitly attests the old remote request is no longer in flight. This is an observation, never a retry.
export function settleForRepair(j, s, id) {
  checkJob(j, { readOnly: true });
  if (j.baseline === null || j.repair) throw Error('没有可核验的活动计划');
  const observed = observedOrder(j, s);
  const i = j.items.find(x => x.id === id);
  if (!i || !uncertain(i) || !i.attempts) throw Error('不是已尝试的未确认条目');
  if (observed.includes(id)) {
    i.state = 'verified';
    i.message = '人工确认操作已结束；完整快照中成员存在，顺序仍须修复';
    record(j, 'observed', { id, manualSettlement: true });
  } else {
    i.state = 'failed';
    i.message = '人工确认操作已结束；完整快照中不存在，未授权重发';
  }
  record(j, 'settled-for-repair', { id, present: observed.includes(id) });
  j.audit = strictAudit(j, s);
  return i;
}

const planFingerprint = j => JSON.stringify([j.target, j.mode, j.displayOrder, j.owner, j.baseline, j.items]);

// Repair preview uses all desired rows (including the still-unwritten suffix).
// Only manual removal is supported; no API call is generated. A baseline or untracked member blocks repair.
export function previewRepair(j, s, replacement = null) {
  checkJob(j);
  if (j.baseline === null || j.repair) throw Error('必须先建立基线且没有其他待完成修复');
  if (j.items.some(uncertain)) throw Error('存在不确定写入；请先核验或人工确认该操作已结束');
  const a = observedOrder(j, s);
  const next = structuredClone(j.items);

  if (replacement) {
    const i = next.find(i => i.rank === String(replacement.rank));
    if (!i || subjectId(replacement.url) !== replacement.id) throw Error('替换条目或排名无效');
    const c = replacement.candidate;
    if (j.mode === 'live' && (!c || c.id !== replacement.id || c.url !== replacement.url || c.source !== 'detail' || !freezeIdentity(c))) {
      throw Error('替换必须具有完整真实详情');
    }
    if (c && (c.id !== replacement.id || c.url !== replacement.url)) throw Error('替换详情与目标不一致');
    Object.assign(i, {
      id: replacement.id,
      url: replacement.url,
      identity: freezeIdentity(c, { allowFixture: j.mode === 'demo' }),
      matchedTitle: c?.title || null,
      matchedArtist: c?.artist || null,
      state: 'pending',
      attempts: 0,
      message: '',
    });
  }

  const ids = next.map(i => i.id);
  if (!unique(ids)) throw Error('替换会产生重复条目，请重新审核');
  const observed = new Set(j.history.filter(h => h.event === 'observed').map(h => h.id));
  const attempted = new Set(j.items.filter(i => i.state === 'verified' && i.attempts && observed.has(i.id)).map(i => i.id));
  const protectedIds = new Set(j.baseline);
  const managed = new Set([...attempted].filter(id => !protectedIds.has(id)));
  const unknown = a.filter(id => !managed.has(id));
  if (unknown.length) throw Error('存在原有或外部条目，禁止生成删除清单：' + unknown.join(', '));
  const p = planAppendRepair(a, ids, managed);
  if (!p.feasible) throw Error('修复会涉及受保护条目');

  return {
    ...p,
    base: planFingerprint(j),
    observed: a,
    next,
    replacement,
    owner: s.owner,
    createdAt: new Date().toISOString(),
  };
}

export function acceptRepair(j, preview) {
  checkJob(j);
  if (j.repair) throw Error('已有待修复计划');
  if (preview.base !== planFingerprint(j)) throw Error('修复预览已过期，请重新核验');
  j.repair = structuredClone(preview);
  record(j, 'repair-preview', { remove: preview.remove, append: preview.append, replacement: preview.replacement });
}

export function finishRepair(j, s) {
  checkJob(j);
  const p = j.repair;
  if (!p) throw Error('没有修复计划');
  if (p.base !== planFingerprint(j)) throw Error('修复预览与当前计划不一致或版本过旧，请取消后重新生成');
  if (s.owner !== p.owner) throw Error('账户变化');
  const a = observedOrder(j, s);
  if (!equal(a, p.keep)) throw Error('实际豆列尚未精确匹配保留序列；不会补写');
  const kept = new Set(p.keep);
  j.items = p.next.map(i => ({
    ...i,
    state: kept.has(i.id) ? 'verified' : 'pending',
    attempts: kept.has(i.id) ? Math.max(1, i.attempts) : 0,
    message: kept.has(i.id) ? '修复后保留' : '修复后待添加',
  }));
  record(j, 'repair-applied', { remove: p.remove, append: p.append, replacement: p.replacement });
  j.repair = null;
  j.audit = strictAudit(j, s);
  return j;
}

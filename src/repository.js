// Entity-level local storage. No sync, no remote side effects. The in-memory model is a projection.
// Each commit uses a compare-and-swap head inside the same strict transaction as changed records.
export const DB_NAME = 'doulist-studio-local';
export const LEGACY_KEY = 'doulist-workspace-v1';
export const LEGACY_TRAFFIC = 'doulist-traffic-v1';
export const MIGRATED = 'doulist-indexeddb-migrated-v1';

const clone = x => structuredClone(x);
const key = (kind, id = '') => JSON.stringify([kind, id]);
const bytes = x => new TextEncoder().encode(JSON.stringify(x)).length;
const uuid = () => crypto.randomUUID();
const sameHead = (a, b) => (a === null && b === null) || (!!a && !!b && a.generation === b.generation && a.revision === b.revision);
const err = msg => Object.assign(Error(msg), { storageStop: true });
const entries = x => Object.entries(x || {});

// A lossless JSON-domain projection for persisted application records. Arrays keep order.
export function encodeWorkspace(state, { jobOnly = false, rowIndex = null, itemIndex = null, historyFrom = 0 } = {}) {
  const { rows = [], aliases = {}, cache = {}, remembered = {}, job = null, demoLists = {}, ...settings } = state;
  const m = new Map();
  const put = (kind, id, value) => {
    const k = key(kind, id);
    if (m.has(k)) throw err('数据库实体键重复：' + k);
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw err('数据库实体不可序列化：' + k);
    m.set(k, { key: k, kind, id, value: serialized });
  };

  if (rowIndex !== null) {
    if (!rows[rowIndex]) throw err('行索引无效');
    put('row', rowIndex, rows[rowIndex]);
    for (const [k, v] of entries(cache)) put('cache', k, v);
    return m;
  }

  if (!jobOnly) {
    put('settings', '', settings);
    rows.forEach((r, i) => put('row', i, r));
    for (const [k, v] of entries(aliases)) put('alias', k, v);
    for (const [k, v] of entries(cache)) put('cache', k, v);
    for (const [k, v] of entries(remembered)) put('remembered', k, v);
  }
  for (const [k, v] of entries(demoLists)) put('demo', k, v);

  if (job) {
    const { items = [], history = [], audit = null, repair = null, ...header } = job;
    put('job', '', header);
    if (itemIndex === null) {
      items.forEach((v, i) => put('item', i, v));
    } else {
      if (!items[itemIndex] || history.length < historyFrom) throw err('任务增量索引无效');
      put('item', itemIndex, items[itemIndex]);
    }
    for (let i = historyFrom; i < history.length; i++) put('history', i, history[i]);
    if (audit !== null) put('audit', '', audit);
    if (repair !== null) put('repair', '', repair);
  }
  return m;
}

export function decodeWorkspace(records) {
  const grouped = new Map();
  for (const r of records) {
    if (!r || r.key !== key(r.kind, r.id) || typeof r.value !== 'string') throw err('数据库记录损坏');
    const a = grouped.get(r.kind) || new Map();
    if (a.has(r.id)) throw err('数据库记录重复');
    a.set(r.id, JSON.parse(r.value));
    grouped.set(r.kind, a);
  }
  const one = k => grouped.get(k)?.get('');
  const array = k => {
    const a = grouped.get(k) || new Map();
    return Array.from({ length: a.size }, (_, i) => {
      if (!a.has(i)) throw err('数据库记录序号缺失：' + k);
      return a.get(i);
    });
  };
  const object = k => Object.fromEntries(grouped.get(k) || []);

  const settings = one('settings');
  if (!settings || settings.schema !== 1) throw err('数据库工作区结构无效');
  if (
    [...grouped.keys()].some(
      k => !['settings', 'row', 'alias', 'cache', 'remembered', 'demo', 'job', 'item', 'history', 'audit', 'repair'].includes(k)
    )
  ) {
    throw err('未知数据库实体类型');
  }
  const header = one('job');
  if (!header && ['item', 'history', 'audit', 'repair'].some(k => grouped.has(k))) throw err('存在孤立任务记录');

  return {
    ...settings,
    rows: array('row'),
    aliases: object('alias'),
    cache: object('cache'),
    remembered: object('remembered'),
    demoLists: object('demo'),
    job: header
      ? {
          ...header,
          items: array('item'),
          ...(header.policy === 'ranked' || grouped.has('history') ? { history: array('history') } : {}),
          ...(header.policy === 'ranked' || grouped.has('audit') ? { audit: one('audit') ?? null } : {}),
          ...(header.policy === 'ranked' || grouped.has('repair') ? { repair: one('repair') ?? null } : {}),
        }
      : null,
  };
}

export function delta(before, after) {
  return {
    puts: [...after.values()].filter(r => before.get(r.key)?.value !== r.value),
    deletes: [...before.keys()].filter(k => !after.has(k)),
  };
}

export function unresolved(state) {
  return (state.mode === 'live' || state.job?.mode === 'live') && !!state.job?.items?.some(i => ['sending', 'submitted', 'uncertain'].includes(i.state));
}

function journalFor(changes, head, kind) {
  const changed = changes.puts.filter(r => ['item', 'job', 'history', 'repair', 'audit'].includes(r.kind));
  const removed = changes.deletes.filter(k => ['item', 'job', 'history', 'repair', 'audit'].includes(JSON.parse(k)[0]));
  if (!changed.length && !removed.length && kind === 'save') return null;
  return {
    id: `${head.generation}:${head.revision}`,
    generation: head.generation,
    revision: head.revision,
    at: new Date().toISOString(),
    kind,
    changes: changed.map(r =>
      r.kind === 'item'
        ? { kind: r.kind, index: r.id, item: JSON.parse(r.value) }
        : r.kind === 'history'
          ? { kind: r.kind, index: r.id, event: JSON.parse(r.value) }
          : r.kind === 'audit'
            ? { kind: r.kind, id: r.id, status: JSON.parse(r.value).status, orderOK: JSON.parse(r.value).orderOK }
            : { kind: r.kind, id: r.id, value: JSON.parse(r.value) }
    ),
    removed,
  };
}

export class WorkspaceRepository {
  constructor(driver, { legacyRead = async () => ({}), markMigrated = async () => {}, normalize = x => x, blank } = {}) {
    Object.assign(this, { driver, legacyRead, markMigrated, normalize, blank });
    this.head = null;
    this.records = new Map();
    this.kindKeys = new Map();
    this.active = null;
    this.tail = Promise.resolve();
    this.blocked = false;
    this.metrics = { transactions: 0, puts: 0, deletes: 0, logicalBytes: 0 };
  }

  async load() {
    if (this.active) throw err('本会话已加载数据库');
    let db = await this.driver.read();
    if (!db.head) {
      if (db.records.length) throw err('数据库缺少提交头，拒绝恢复旧备份');
      const old = await this.legacyRead();
      if (old[MIGRATED]) throw err('IndexedDB 数据缺失；旧备份可能已过时，禁止自动恢复或写入');
      const state = this.normalize(old[LEGACY_KEY] ?? this.blank());
      const records = encodeWorkspace(state);
      const head = { generation: uuid(), revision: 1 };
      const changes = delta(new Map(), records);
      await this.driver.commit({
        expected: null,
        head,
        ...changes,
        traffic: old[LEGACY_TRAFFIC] ?? null,
        journal: journalFor(changes, head, 'migration'),
      });
      db = { head, records: [...records.values()] };
    }
    if (!Number.isSafeInteger(db.head.revision) || db.head.revision < 1 || typeof db.head.generation !== 'string') {
      throw err('数据库提交头无效');
    }
    this.head = db.head;
    this.records = new Map(db.records.map(r => [r.key, r]));
    this.reindex();
    const state = this.normalize(decodeWorkspace(db.records));
    await this.apply(encodeWorkspace(state), this.head.generation, 'normalize');
    await this.markMigrated();
    this.active = state;
    return state;
  }

  reindex() {
    this.kindKeys = new Map();
    for (const r of this.records.values()) this.indexRecord(r);
  }

  indexRecord(r) {
    let s = this.kindKeys.get(r.kind);
    if (!s) this.kindKeys.set(r.kind, (s = new Set()));
    s.add(r.key);
  }

  save(state, { jobOnly = false, rowIndex = null, itemIndex = null } = {}) {
    if (state !== this.active || this.blocked) return Promise.reject(err('过期工作区或存储故障；请重新打开'));
    let next;
    try {
      if (rowIndex !== null && jobOnly) throw err('保存作用域冲突');
      if (itemIndex !== null && !jobOnly) throw err('任务增量必须明确作用域');
      next = encodeWorkspace(state, {
        jobOnly,
        rowIndex,
        itemIndex,
        historyFrom: itemIndex === null ? 0 : this.kindKeys.get('history')?.size || 0,
      });
    } catch (e) {
      this.blocked = true;
      return Promise.reject(err('数据库编码失败：' + String(e.message || e)));
    }
    return this.enqueue(async () => {
      if (state !== this.active) throw err('工作区代际已变化');
      if (jobOnly || rowIndex !== null) {
        const kinds = rowIndex !== null ? ['cache'] : ['job', 'audit', 'repair', 'demo', ...(itemIndex === null ? ['item', 'history'] : [])];
        const deletes = kinds.flatMap(k => [...(this.kindKeys.get(k) || [])].filter(k2 => !next.has(k2)));
        const puts = [...next.values()].filter(r => this.records.get(r.key)?.value !== r.value);
        await this.commitChanges({ puts, deletes }, this.head.generation, 'save');
      } else {
        await this.apply(next, this.head.generation, 'save');
      }
    });
  }

  enqueue(fn) {
    const p = this.tail.then(async () => {
      if (this.blocked) throw err('数据库写入已停止，请重新打开工作台');
      return fn();
    });
    this.tail = p.catch(() => {});
    return p;
  }

  async apply(next, generation, kind, archive = null) {
    return this.commitChanges(delta(this.records, next), generation, kind, archive);
  }

  async commitChanges(changes, generation, kind, archive = null) {
    if (!changes.puts.length && !changes.deletes.length && ['save', 'normalize'].includes(kind)) return;
    const head = { generation, revision: this.head.revision + 1 };
    let journal;
    try {
      journal = journalFor(changes, head, kind);
      await this.driver.commit({ expected: this.head, head, ...changes, archive, journal });
    } catch (e) {
      this.blocked = true;
      throw err('数据库事务未确认完成，禁止后续自动操作：' + String(e.message || e));
    }
    this.head = head;
    for (const k of changes.deletes) {
      const r = this.records.get(k);
      if (r) this.kindKeys.get(r.kind)?.delete(k);
      this.records.delete(k);
    }
    for (const r of changes.puts) {
      this.records.set(r.key, r);
      this.indexRecord(r);
    }
    this.metrics.transactions++;
    this.metrics.puts += changes.puts.length;
    this.metrics.deletes += changes.deletes.length;
    this.metrics.logicalBytes += bytes({ head, ...changes, journal, archive });
  }

  replace(old, next) {
    if (old !== this.active || this.blocked) return Promise.reject(err('过期工作区'));
    if (unresolved(old)) return Promise.reject(Error('存在未确认的真实写入，禁止清除任务；先核验并处理'));
    let encoded;
    try {
      encoded = encodeWorkspace(next);
    } catch (e) {
      this.blocked = true;
      return Promise.reject(err('数据库编码失败：' + String(e.message || e)));
    }
    return this.enqueue(async () => {
      if (old !== this.active) throw err('工作区代际已变化');
      if (unresolved(old)) throw Error('存在未确认写入；先核验并处理');
      const previous = decodeWorkspace([...this.records.values()]);
      if (unresolved(previous)) throw err('持久化任务存在未确认真实写入');
      const { cache, remembered, ...archived } = previous;
      const archive = previous.job
        ? { id: this.head.generation, generation: this.head.generation, at: new Date().toISOString(), state: archived }
        : null;
      await this.apply(encoded, uuid(), 'replace', archive);
      this.active = next;
      return next;
    });
  }

  observe(state, row) {
    if (state !== this.active || this.blocked) throw err('过期工作区');
    return { generation: this.head.generation, state, row, snapshot: JSON.stringify(row) };
  }

  isCurrent(token) {
    return (
      !this.blocked &&
      token.generation === this.head.generation &&
      token.state === this.active &&
      (!token.row || this.active.rows.includes(token.row)) &&
      JSON.stringify(token.row) === token.snapshot
    );
  }

  async trafficRead() {
    if (this.blocked || !this.active) throw err('数据库未就绪');
    const value = await this.driver.trafficRead();
    this.trafficObserved = clone(value);
    return value;
  }

  async trafficWrite(value) {
    if (this.blocked || !this.active) throw err('数据库未就绪');
    try {
      if (!Object.hasOwn(this, 'trafficObserved')) throw err('未读取访问预算');
      await this.driver.trafficWrite(value, this.trafficObserved);
      this.trafficObserved = clone(value);
    } catch (e) {
      this.blocked = true;
      throw err('访问预算事务失败：' + String(e.message || e));
    }
  }

  async exportLocal() {
    await this.tail;
    const out = await this.driver.exportLocal();
    if (!out.head) {
      const old = await this.legacyRead();
      if (old?.[LEGACY_KEY]) out.rawLegacyWorkspace = old[LEGACY_KEY];
    }
    return out;
  }

  async storageStats() {
    await this.tail;
    const out = await this.driver.exportLocal();
    const byKind = {};
    for (const [k, set] of this.kindKeys) byKind[k] = set.size;
    const logicalBytes = bytes([...this.records.values()]) + bytes(out.journal || []) + bytes(out.archives || []);
    return {
      records: this.records.size,
      byKind,
      journal: (out.journal || []).length,
      archives: (out.archives || []).length,
      estimatedBytes: logicalBytes,
    };
  }

  compactHistory({ graceMs = 86400000, keepArchives = 5, keepJournal = 500, now = Date.now() } = {}) {
    if (this.blocked || !this.active) return Promise.reject(err('数据库未就绪或已停止'));
    if (
      !Number.isFinite(graceMs) ||
      graceMs < 0 ||
      !Number.isSafeInteger(keepArchives) ||
      keepArchives < 0 ||
      !Number.isSafeInteger(keepJournal) ||
      keepJournal < 0 ||
      !Number.isFinite(now)
    ) {
      return Promise.reject(Error('无效的清理参数'));
    }
    if (unresolved(this.active)) return Promise.reject(Error('存在未确认的真实写入，禁止清理历史记录'));
    if (typeof this.driver.compact !== 'function') return Promise.resolve({ deletedArchives: 0, deletedJournal: 0, unsupported: true });
    return this.enqueue(async () => {
      if (!this.active) throw err('数据库未就绪');
      if (unresolved(decodeWorkspace([...this.records.values()]))) throw err('持久化任务存在未确认真实写入');
      const newHead = { generation: this.head.generation, revision: this.head.revision + 1 };
      let res;
      try {
        res = await this.driver.compact({
          expected: this.head,
          newHead,
          activeGeneration: this.head.generation,
          graceMs,
          keepArchives,
          keepJournal,
          now,
        });
      } catch (e) {
        this.blocked = true;
        throw err('历史清理事务未确认完成，禁止后续自动操作：' + String(e.message || e));
      }
      if (res?.committed) this.head = newHead;
      return res || { deletedArchives: 0, deletedJournal: 0, committed: false };
    });
  }
}

// Native IndexedDB adapter. Every critical Promise resolves ONLY on transaction.complete.
function txDone(tx, readResult = () => undefined) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => {
      try {
        resolve(readResult());
      } catch (e) {
        reject(e);
      }
    };
    tx.onabort = () => reject(tx.error || Error('IndexedDB transaction aborted'));
  });
}

export async function openDriver(factory = globalThis.indexedDB, name = DB_NAME) {
  if (!factory) throw err('IndexedDB 不可用；禁止使用旧整库写入路径');
  const db = await new Promise((resolve, reject) => {
    const r = factory.open(name, 1);
    let blocked = false;
    r.onupgradeneeded = () => {
      for (const n of ['meta', 'records', 'journal', 'archives', 'traffic']) {
        if (!r.result.objectStoreNames.contains(n)) {
          r.result.createObjectStore(n, { keyPath: n === 'records' ? 'key' : 'id' });
        }
      }
    };
    r.onblocked = () => {
      blocked = true;
      reject(err('数据库被其他窗口占用'));
    };
    r.onerror = () => reject(r.error);
    r.onsuccess = () => {
      if (blocked) r.result.close();
      else resolve(r.result);
    };
  });
  db.onversionchange = () => db.close();

  const read = () => {
    const t = db.transaction(['meta', 'records'], 'readonly');
    const h = t.objectStore('meta').get('head');
    const r = t.objectStore('records').getAll();
    return txDone(t, () => ({ head: h.result?.value ?? null, records: r.result }));
  };

  const commit = ({ expected, head, puts, deletes, journal, archive, traffic }) => {
    const names = ['meta', 'records', 'journal', 'archives', ...(traffic !== undefined ? ['traffic'] : [])];
    const t = db.transaction(names, 'readwrite', { durability: 'strict' });
    let cause = null;
    const result = txDone(t);
    const meta = t.objectStore('meta');
    const r = meta.get('head');
    r.onsuccess = () => {
      try {
        if (!sameHead(r.result?.value ?? null, expected)) throw err('数据库版本冲突（其他写者或过期会话）');
        const store = t.objectStore('records');
        for (const k of deletes) store.delete(k);
        for (const p of puts) store.put(p);
        if (journal) t.objectStore('journal').add(journal);
        if (archive) t.objectStore('archives').add(archive);
        if (traffic !== undefined) t.objectStore('traffic').add({ id: 'budget', value: traffic });
        meta.put({ id: 'head', value: head });
      } catch (e) {
        cause = e;
        t.abort();
      }
    };
    return result.catch(e => {
      throw cause || e;
    });
  };

  const trafficRead = () => {
    const t = db.transaction('traffic', 'readonly');
    const r = t.objectStore('traffic').get('budget');
    return txDone(t, () => {
      if (!r.result) throw err('访问预算记录缺失');
      return r.result.value;
    });
  };

  const trafficWrite = (value, expected) => {
    const t = db.transaction('traffic', 'readwrite', { durability: 'strict' });
    const done = txDone(t);
    const store = t.objectStore('traffic');
    const r = store.get('budget');
    let cause;
    r.onsuccess = () => {
      try {
        if (!r.result || JSON.stringify(r.result.value) !== JSON.stringify(expected)) throw err('访问预算版本冲突');
        store.put({ id: 'budget', value });
      } catch (e) {
        cause = e;
        t.abort();
      }
    };
    return done.catch(e => {
      throw cause || e;
    });
  };

  const exportLocal = () => {
    const t = db.transaction(['meta', 'records', 'journal', 'archives'], 'readonly');
    const h = t.objectStore('meta').get('head');
    const r = t.objectStore('records').getAll();
    const j = t.objectStore('journal').getAll();
    const a = t.objectStore('archives').getAll();
    return txDone(t, () => ({
      format: 'doulist-local-backup-v1',
      head: h.result?.value ?? null,
      ...(() => {
        try {
          return { workspace: decodeWorkspace(r.result) };
        } catch (e) {
          return { workspace: null, rawRecords: r.result, decodeError: String(e.message || e) };
        }
      })(),
      journal: j.result,
      archives: a.result,
      exportedAt: new Date().toISOString(),
      warning: '仅备份/审计；不可直接恢复活动写入任务。访问预算不导出。',
    }));
  };

  const compact = ({ expected, newHead, activeGeneration, graceMs, keepArchives, keepJournal, now }) => {
    const t = db.transaction(['meta', 'journal', 'archives'], 'readwrite', { durability: 'strict' });
    let cause = null;
    let outcome = { deletedArchives: 0, deletedJournal: 0, committed: false };
    const done = txDone(t, () => outcome);
    const meta = t.objectStore('meta');
    const hReq = meta.get('head');
    const jStore = t.objectStore('journal');
    const aStore = t.objectStore('archives');
    const jReq = jStore.getAll();
    const aReq = aStore.getAll();
    const byRecent = (x, y) => (Date.parse(y.at) || 0) - (Date.parse(x.at) || 0) || (y.revision || 0) - (x.revision || 0);
    const withinGrace = x => {
      const ts = Date.parse(x?.at);
      return !Number.isFinite(ts) || ts > now || now - ts < graceMs;
    };
    let ready = 0;
    const maybeRun = () => {
      if (++ready < 3) return;
      try {
        if (!sameHead(hReq.result?.value ?? null, expected)) throw err('数据库版本冲突（其他写者或过期会话）');
        const archives = [...(aReq.result || [])].sort(byRecent);
        const delArchives = archives.filter(
          (a, idx) => idx >= keepArchives && a.generation !== activeGeneration && !withinGrace(a) && !unresolved(a.state)
        );
        const journal = [...(jReq.result || [])].sort(byRecent);
        const delJournal = journal.filter(
          (j, idx) =>
            idx >= keepJournal &&
            j.generation !== activeGeneration &&
            !withinGrace(j) &&
            !j.changes?.some(c => c.kind === 'item' && ['sending', 'submitted', 'uncertain'].includes(c.item?.state))
        );
        if (!delArchives.length && !delJournal.length) return;
        for (const a of delArchives) aStore.delete(a.id);
        for (const j of delJournal) jStore.delete(j.id);
        jStore.add({
          id: `${newHead.generation}:${newHead.revision}`,
          generation: newHead.generation,
          revision: newHead.revision,
          at: new Date(now).toISOString(),
          kind: 'compaction',
          deletedArchives: delArchives.length,
          deletedJournal: delJournal.length,
          graceMs,
        });
        meta.put({ id: 'head', value: newHead });
        outcome = { deletedArchives: delArchives.length, deletedJournal: delJournal.length, committed: true };
      } catch (e) {
        cause = e;
        t.abort();
      }
    };
    hReq.onsuccess = maybeRun;
    jReq.onsuccess = maybeRun;
    aReq.onsuccess = maybeRun;
    return done.catch(e => {
      throw cause || e;
    });
  };

  return { read, commit, trafficRead, trafficWrite, exportLocal, compact, close: () => db.close() };
}

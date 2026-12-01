import { subjectId } from './core.js';
import { WorkspaceRepository, openDriver, LEGACY_KEY, LEGACY_TRAFFIC, MIGRATED } from './repository.js';

export const MATCHER_VERSION = 9;
// Search results and unfinished retrievals use this revision without changing review selections.
const RETRIEVAL_VERSION = 3;

export const blank = () => ({
  schema: 1,
  matcherVersion: MATCHER_VERSION,
  rows: [],
  aliases: {},
  cache: {},
  remembered: {},
  job: null,
  mode: 'live',
  target: '',
  demoLists: {},
  text: '',
  format: 'auto',
  order: 'artist-first',
  commentStyle: 'rank',
});

export function normalizeWorkspace(x) {
  if (x?.schema !== 1) throw Error('不支持的工作区版本');
  const state = { ...blank(), ...x };
  if (!state.job && state.mode === 'demo') {
    state.mode = 'live';
    state.cache = {};
    state.demoLists = {};
  }
  if (!['rank', 'full', 'note-only'].includes(state.commentStyle)) state.commentStyle = 'rank';
  if (
    !Array.isArray(state.rows) ||
    !['live', 'demo'].includes(state.mode) ||
    ['aliases', 'cache', 'remembered', 'demoLists'].some(k => !state[k] || typeof state[k] !== 'object' || Array.isArray(state[k]))
  ) {
    throw Error('工作区数据类型异常，禁止自动操作');
  }
  if (x.matcherVersion !== MATCHER_VERSION) {
    state.cache = {};
    if (!state.job) {
      for (const r of state.rows) {
        if (!r || typeof r !== 'object') continue;
        delete r.searchCheckpoint;
        if (r.searchState === 'preselected') {
          r.selected = null;
          r.searchState = 'review';
        }
      }
    }
    state.matcherVersion = MATCHER_VERSION;
  }

  const keys = state.rows.map(r => r?.key).filter(Boolean);
  if (
    new Set(keys).size !== keys.length ||
    state.rows.some(
      r =>
        !r ||
        typeof r !== 'object' ||
        ((x.matcherVersion === MATCHER_VERSION || state.job) && !Array.isArray(r.candidates)) ||
        (r.selected && (!Array.isArray(r.candidates) || r.candidates.filter(c => c.id === r.selected && subjectId(c.url) === c.id).length !== 1))
    )
  ) {
    throw Error('工作区记录键或候选选择不一致，禁止自动操作');
  }
  for (const r of state.rows) {
    if (!Array.isArray(r.candidates)) {
      r.candidates = [];
      r.parseIssue = '旧记录缺少候选结构，请重新解析';
    }
  }
  if (state.job) {
    const j = state.job;
    if (
      !Array.isArray(j.items) ||
      j.items.some(
        i =>
          !i ||
          !['pending', 'sending', 'submitted', 'uncertain', 'failed', 'verified', 'existing'].includes(i.state) ||
          !Number.isSafeInteger(i.attempts) ||
          i.attempts < 0
      ) ||
      new Set(j.items.map(i => i.id)).size !== j.items.length
    ) {
      throw Error('任务记录损坏，禁止自动操作');
    }
    if (j.policy === 'ranked' && (!Array.isArray(j.history) || !['oldest', 'newest'].includes(j.displayOrder))) {
      throw Error('严格计划结构异常');
    }
    if (j.mode === 'live' && j.items.some(i => ['sending', 'submitted'].includes(i.state) && i.attempts === 0)) {
      throw Error('未确认写入缺少尝试记录');
    }
    if (j.mode && j.mode !== state.mode) throw Error('任务与工作区模式不一致');
    if (j.mode === 'live' && (!/^\d+$/.test(j.target) || j.items.some(i => subjectId(i.url) !== i.id))) {
      throw Error('真实任务目标或条目身份损坏');
    }
  }
  return state;
}

let repository;

// Explicit dependency injection for test harnesses. Browser production always uses native IndexedDB.
export async function load({ driver } = {}) {
  repository = new WorkspaceRepository(driver || (await openDriver()), {
    blank,
    normalize: normalizeWorkspace,
    legacyRead: () => chrome.storage.local.get([LEGACY_KEY, LEGACY_TRAFFIC, MIGRATED]),
    markMigrated: () => chrome.storage.local.set({ [MIGRATED]: true }),
  });
  return repository.load();
}

const repo = () => {
  if (!repository) throw Error('数据库未加载');
  return repository;
};

export const save = (x, options) => repo().save(x, options);
export const replaceWorkspace = (old, next) => repo().replace(old, next);
export const observe = (state, row) => repo().observe(state, row);
export const isCurrent = token => repo().isCurrent(token);
export const readTraffic = () => repo().trafficRead();
export const writeTraffic = x => repo().trafficWrite(x);
export const exportLocal = () => repo().exportLocal();
export const storageStats = () => repo().storageStats();
export const compactHistory = options => repo().compactHistory(options);

function aliasDigest(aliases) {
  const data = JSON.stringify(Object.keys(aliases).sort().map(key => [
    key, Array.isArray(aliases[key]) ? [...new Set(aliases[key])].sort() : [],
  ]));
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < data.length; i++) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(data.charCodeAt(i))) * 0x100000001b3n);
  }
  return hash.toString(16);
}

export const cacheKey = (r, aliases = {}) =>
  JSON.stringify([r.artist, r.title, r.year || '', r.edition || '', aliasDigest(aliases), RETRIEVAL_VERSION]);

export function getCache(state, r, now = Date.now()) {
  const c = state.cache[cacheKey(r, state.aliases)];
  return c &&
    c.version === MATCHER_VERSION &&
    Array.isArray(c.items) &&
    (c.items.length > 0 || c.empty === true) &&
    Number.isFinite(c.at) &&
    now - c.at < (c.empty ? 3600000 : 86400000) &&
    now >= c.at
    ? Object.defineProperty([...c.items], 'trace', { value: c.trace || [] })
    : null;
}

export function putCache(state, r, items) {
  if (!Array.isArray(items) || items.cacheable === false || (!items.length && !items.explicitEmpty)) return;
  const now = Date.now();
  state.cache[cacheKey(r, state.aliases)] = {
    version: MATCHER_VERSION, at: now, items: [...items], empty: items.explicitEmpty === true,
    trace: items.trace || [],
  };
  const keys = Object.keys(state.cache).sort((a, b) => state.cache[b].at - state.cache[a].at);
  let size = 2;
  let n = 0;
  const encoder = new TextEncoder();
  for (const k of keys) {
    const v = state.cache[k];
    const cost = encoder.encode(JSON.stringify(k) + ':' + JSON.stringify(v) + (n ? ',' : '')).length;
    if (
      !Number.isFinite(v.at) ||
      v.at > now ||
      now - v.at >= (v.empty ? 3600000 : 86400000) ||
      n >= 500 ||
      size + cost > 1024 * 1024
    ) {
      delete state.cache[k];
      continue;
    }
    size += cost;
    n++;
  }
}

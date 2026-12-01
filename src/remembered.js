// User-approved local link hints, not a cache of current Douban facts.
// Exact source identity only. No fuzzy matching, rank, alias expansion, or network in this module.
import { subjectId, subjectUrl, match, freezeIdentity } from './core.js';
import { cacheKey, getCache, putCache, MATCHER_VERSION } from './store.js';

const literal = x => String(x ?? '').normalize('NFC').trim();

export function memoryKey(r) {
  const a = literal(r.artist);
  const t = literal(r.title);
  const y = literal(r.year);
  const e = literal(r.edition);
  return a && t && /^(19|20)\d{2}$/.test(y) && !r.parseIssue ? JSON.stringify([a, t, y, e]) : null;
}

export function rememberedHint(bank, r) {
  const k = memoryKey(r);
  const x = k && Object.hasOwn(bank || {}, k) ? bank[k] : null;
  if (!x || x.conflict || !/^\d+$/.test(x.id || '') || !Number.isFinite(x.at)) return null;
  return {
    id: x.id,
    url: subjectUrl(x.id),
    at: x.at,
    identity: x.identity || null,
    approvalOrigin: x.approvalOrigin || 'legacy',
    matcherVersion: x.matcherVersion || null,
  };
}

export function rememberApproved(bank, rows, now = Date.now()) {
  const next = { ...(bank || {}) };
  for (const r of rows) {
    const k = memoryKey(r);
    if (!k || !['manual', 'preselected'].includes(r.searchState)) continue;
    const c = r.candidates?.find(c => c.id === r.selected && subjectId(c.url) === c.id);
    if (!c || c.source !== 'detail') continue;
    const old = next[k];
    if (old?.id === c.id && old.approvalOrigin === 'manual-row' && r.searchState === 'preselected') continue;
    next[k] =
      old?.conflict || (old && old.id !== c.id)
        ? { conflict: true, at: now }
        : {
            id: c.id,
            at: now,
            identity: freezeIdentity(c),
            approvalOrigin: r.searchState === 'manual' ? 'manual-row' : 'batch-accepted-auto',
            matcherVersion: MATCHER_VERSION,
          };
  }
  return next;
}

// A historical hint never gains automatic selection even if the freshly read page is a perfect match.
// Explicit input link has priority. Failure does not trigger a second network request or fallback.
export async function reviewLink(row, hint, adapter, aliases = {}) {
  const url = row.url || hint?.url;
  const id = subjectId(url);
  if (!id) throw Error('历史或指定链接无效');
  const c = await adapter.detail(subjectUrl(id));
  if (c.id !== id || subjectId(c.url) !== id || c.source !== 'detail') {
    throw Error('无法核对历史或指定条目的真实详情');
  }
  const m = match({ ...row, url: subjectUrl(id) }, [c], aliases);
  return {
    ...m,
    selected: null,
    searchState: 'review',
    recommendation:
      hint && !row.url
        ? `本机历史链接（${hint.approvalOrigin || '旧版来源未知'}）；已重新读取详情，未比较其他版本。请重新确认，或重新搜索。`
        : '指定链接已读取详情，请人工确认。',
    reusedHint: !!(hint && !row.url),
  };
}

// Same production routing used by the workbench: fresh cache, known-link review, or ordinary search.
export function historicalReview(row, hint, aliases = {}) {
  if (
    !hint?.identity ||
    hint.approvalOrigin !== 'manual-row' ||
    hint.matcherVersion !== MATCHER_VERSION ||
    hint.identity.source !== 'detail' ||
    !hint.identity.title ||
    !hint.identity.artist ||
    !/^(19|20)\d{2}$/.test(String(hint.identity.year || '')) ||
    !hint.identity.albumType ||
    !hint.identity.edition ||
    typeof hint.identity.editionWarning !== 'boolean' ||
    subjectId(hint.url) !== hint.id
  ) {
    return null;
  }
  const c = { ...hint.identity, id: hint.id, url: hint.url, source: 'historical-approved', historyAt: hint.at };
  const m = match({ ...row, url: hint.url }, [c], aliases);
  return {
    ...m,
    selected: null,
    searchState: 'review',
    recommendation: '本机历史确认快照（未联网刷新，人数未知）；请确认，写入前在必经详情页再次核对身份。',
    reusedHint: true,
  };
}

export async function resolveCandidates(state, row, adapter, {
  historicalPreview = false, forceFreshSearch = false, onCheckpoint,
} = {}) {
  const key = cacheKey(row, state.aliases);
  const saved = row.searchCheckpoint;
  const checkpoint = !forceFreshSearch && saved?.key === key && saved?.version === MATCHER_VERSION ? saved.cursor : null;
  let items = state.mode === 'live' && !row.url && !forceFreshSearch && !checkpoint ? getCache(state, row) : null;
  const hint =
    state.mode === 'live' && !forceFreshSearch && !checkpoint && !row.ignoreRemembered && !row.url && (!items || !items.length)
      ? rememberedHint(state.remembered, row)
      : null;
  if (historicalPreview && hint && !row.url) {
    const offline = historicalReview(row, hint, state.aliases);
    if (offline) return offline;
  }
  if (state.mode === 'live' && (row.url || hint)) return reviewLink(row, hint, adapter, state.aliases);
  if (!items) {
    items = await adapter.search(row, {
      aliases: state.aliases, checkpoint,
      onCheckpoint: onCheckpoint && (cursor => onCheckpoint({ key, version: MATCHER_VERSION, cursor })),
    });
    if (state.mode === 'live') putCache(state, row, items);
  }
  return { ...match(row, items, state.aliases), reusedHint: false, searchTrace: items.trace || [] };
}

// Import only historical link hints from a local backup. Never restore execution, budgets or credentials.
// Imported evidence is untrusted until a real detail page is read and the user confirms again.
export function mergeKnowledge(current, backup, now = Date.now()) {
  if (
    !backup ||
    backup.format !== 'doulist-local-backup-v1' ||
    !backup.workspace?.remembered ||
    Array.isArray(backup.workspace.remembered) ||
    typeof backup.workspace.remembered !== 'object'
  ) {
    throw Error('不是支持的本地知识库备份');
  }
  const next = { ...(current || {}) };
  let added = 0;
  let conflicts = 0;
  let ignored = 0;

  for (const [key, value] of Object.entries(backup.workspace.remembered)) {
    let fields;
    try {
      fields = JSON.parse(key);
    } catch {
      ignored++;
      continue;
    }
    if (
      !Array.isArray(fields) ||
      fields.length !== 4 ||
      fields.some(x => typeof x !== 'string') ||
      memoryKey({ artist: fields[0], title: fields[1], year: fields[2], edition: fields[3] }) !== key ||
      !value ||
      typeof value !== 'object' ||
      (value.conflict !== true && (typeof value.id !== 'string' || !/^\d+$/.test(value.id)))
    ) {
      ignored++;
      continue;
    }
    const old = next[key];
    if (old?.conflict) {
      ignored++;
      continue;
    }
    if (value.conflict === true || (old && old.id !== value.id)) {
      next[key] = { conflict: true, at: now };
      conflicts++;
      continue;
    }
    if (old) {
      ignored++;
      continue;
    }
    next[key] = { id: value.id, at: now, identity: null, imported: true, approvalOrigin: 'imported-hint', matcherVersion: null };
    added++;
  }
  return { remembered: next, added, conflicts, ignored };
}

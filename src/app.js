import {accountId} from './silent.js';
import {rememberApproved, resolveCandidates, mergeKnowledge} from './remembered.js';
import {TrafficGate} from './traffic.js';
import {PLAN_VERSION, newStrictJob, runStrict, strictAudit, orderedSnapshot, reconcile, authorizeRankedRetry, previewRepair, acceptRepair, finishRepair, settleForRepair, canReleasePlan} from './strict.js';
import {sessionAdapter} from './session.js';
import {parse, inputIssue, match, subjectId, listId, buildQueue, noteFor, csvSpreadsheetCell, subjectUrl, listUrl, musicSearchUrl} from './core.js';
import {load, save, blank, cacheKey, MATCHER_VERSION, replaceWorkspace, observe, isCurrent, readTraffic, writeTraffic, exportLocal} from './store.js';
import {runQueue, verifyQueue, settleCollection} from './queue.js';
import {BrowserAdapter, wait} from './site.js';
import {
  el, btn, link, evidenceBadge, rowBadgeSpec, queueBadgeSpec, formatRating, sourceLabel,
  filterRows, rowFingerprint, computeDimChecks, buildCandidatePlate, buildRowElement, renderAuditLedgerView,
} from './ui.js';

const $ = id => document.getElementById(id);
const PAGE = 50;
const THEME_KEY = 'doulist-studio-theme-v1';
const HISTORICAL_PREVIEW_KEY = 'doulist-studio-historical-preview-v1';

let page = 0;
let filter = 'all';
let queuePage = 0;
let activeStage = 'import';
let activeRowKey = null;
let cooldownTimer = null;
let lastRenderedInspectorSig = '';
let state;
let busy = false;
let paused = false;
let storageBroken = false;
let lockRelease;
let drawerTrigger = null;
const rowNodeCache = new Map();
const prevVerifiedIds = new Set();
let initializedVerifiedSet = false;

const live = new BrowserAdapter({
  interval: 600,
  paused: () => paused,
  onStatus: msg => status(msg, /续等|秒后重试/.test(msg) ? 'warn' : 'busy'),
  traffic: new TrafficGate({
    read: readTraffic,
    write: writeTraffic,
    initialJitter: 0,
    minSpacing: 2500,
    jitter: 1500,
    dialogSpacing: 600,
    dialogJitter: 400,
    writeMinSpacing: 5000,
    writeJitter: 3000,
    commitPause: 1200,
    commitPauseJitter: 800,
    baseCooldown: 180000,
    maxCooldown: 1800000,
    cooldownJitter: 60000,
    authorize: () => askConfirm('豆瓣法律声明要求相关授权。只有在你已取得相应许可时才可自动访问与写入。确认已获许可？', { title: '合规授权确认', confirmText: '确认已获许可' }),
    paused: () => paused,
    onStatus: msg => status(msg, 'warn'),
  }),
});

let confirmResolve = null;

function askConfirm(message, { title = '操作确认', confirmText = '确认', cancelText = '取消', danger = false } = {}) {
  const dialog = $('confirmDialog');
  const backdrop = $('confirmBackdrop');
  const okBtn = $('confirmOk');
  const cancelBtn = $('confirmCancel');
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function' || !dialog || !backdrop || !okBtn || !cancelBtn) {
    return Promise.resolve(typeof confirm === 'function' ? confirm(message) : false);
  }
  if (confirmResolve) {
    const prev = confirmResolve;
    confirmResolve = null;
    prev(false);
  }
  const previousFocus = document.activeElement;
  $('confirmTitle').textContent = title;
  $('confirmMessage').textContent = String(message ?? '');
  okBtn.textContent = confirmText;
  cancelBtn.textContent = cancelText;
  okBtn.className = danger ? 'danger-btn' : 'ink-btn';
  backdrop.hidden = false;
  dialog.hidden = false;
  okBtn.focus?.();

  return new Promise(resolve => {
    const finish = result => {
      if (!confirmResolve) return;
      confirmResolve = null;
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      backdrop.removeEventListener('click', onCancel);
      window.removeEventListener('keydown', onKey);
      dialog.hidden = true;
      backdrop.hidden = true;
      previousFocus?.focus?.();
      resolve(result);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
    };
    confirmResolve = finish;
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    backdrop.addEventListener('click', onCancel);
    window.addEventListener('keydown', onKey);
  });
}

function setStatusDot(kind = 'ready') {
  const dot = $('statusDot');
  if (!dot) return;
  dot.className = 'lamp-dot' + (kind === 'busy' ? ' is-busy' : kind === 'warn' ? ' is-warn' : kind === 'error' ? ' is-error' : '');
}

const status = (s, kind = null) => {
  $('status').textContent = s;
  if (kind) {
    setStatusDot(kind);
  } else if (/停止|失败|冲突|损坏|异常|不可用/.test(String(s))) {
    setStatusDot('error');
  } else if (/冷却|暂停|倒计时|复核|未确认/.test(String(s))) {
    setStatusDot('warn');
  } else if (busy) {
    setStatusDot('busy');
  } else {
    setStatusDot('ready');
  }
};

function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement?.setAttribute?.('data-theme', next);
  const toggle = $('themeToggle');
  if (toggle) toggle.textContent = next === 'dark' ? '画廊白' : '暗室';
  try { globalThis.localStorage?.setItem(THEME_KEY, next); } catch {}
}

function initTheme() {
  let saved = null;
  try { saved = globalThis.localStorage?.getItem(THEME_KEY); } catch {}
  if (!saved && typeof globalThis.matchMedia === 'function') {
    try { saved = globalThis.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch {}
  }
  applyTheme(saved || 'light');
}

function setStage(nextStage) {
  if (!['import', 'review', 'execute'].includes(nextStage)) return;
  activeStage = nextStage;
  if ($('reveal')) $('reveal').textContent = activeStage === 'execute' ? '查看执行用豆瓣页' : '查看豆瓣音乐页';
  const map = {
    import: ['tabImport', 'stageImport'],
    review: ['tabReview', 'stageReview'],
    execute: ['tabExecute', 'stageExecute'],
  };
  for (const [k, [tabId, panelId]] of Object.entries(map)) {
    const active = k === activeStage;
    const tab = $(tabId), panel = $(panelId);
    if (tab) {
      tab.className = 'chapter-tab' + (active ? ' active' : '');
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    if (panel) {
      panel.hidden = !active;
      panel.className = 'stage-panel' + (active ? ' active' : '');
    }
  }
}

function openSettingsDrawer(open) {
  const drawer = $('settingsDrawer');
  const backdrop = $('settingsBackdrop');
  const toggle = $('settingsToggle');
  if (!drawer || !backdrop) return;
  drawer.hidden = !open;
  backdrop.hidden = !open;
  toggle?.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) {
    drawerTrigger = document.activeElement || toggle;
    $('settingsClose')?.focus?.();
  } else if (drawerTrigger) {
    drawerTrigger.focus?.();
    drawerTrigger = null;
  }
}

function stopCooldownTimer() {
  if (cooldownTimer) { clearInterval(cooldownTimer); cooldownTimer = null; }
}

function startCooldownTimer(until, prefix = '保护性冷却中', restricted = false) {
  stopCooldownTimer();
  if (!until || until <= Date.now()) return;
  const isLong = restricted || (until - Date.now() > 2 * 3600000);
  const tick = () => {
    const left = Math.ceil((until - Date.now()) / 1000);
    if (left <= 0) {
      stopCooldownTimer();
      status('冷却已结束，可继续操作', 'ready');
      return;
    }
    const hint = isLong
      ? '（触发站点限制或长冷却，请稍后再试）'
      : '（保护性冷却期间不会自动重试）';
    status(`${prefix}：还剩 ${left} 秒 ${hint}`, 'warn');
  };
  tick();
  cooldownTimer = setInterval(tick, 1000);
}

const persist = async options => {
  try {
    await save(state, options);
  } catch (e) {
    storageBroken = true;
    status('存储未确认，停止操作。请重新打开工作台：' + e.message, 'error');
    throw e;
  }
};

const isLocked = () => busy || storageBroken || !!state.job;
const editable = r => !isLocked() && (!r || state.rows.includes(r));

function paging(id, n, p, set) {
  const root = $(id);
  root.replaceChildren();
  const max = Math.max(0, Math.ceil(n / PAGE) - 1);
  if (n <= PAGE) {
    root.append(el('span', `共 ${n} 条`));
    return;
  }
  const prev = btn('上一页', () => { set(p - 1); render(); });
  const next = btn('下一页', () => { set(p + 1); render(); });
  prev.disabled = p <= 0;
  next.disabled = p >= max;
  root.append(prev, el('span', `${p + 1}/${max + 1} · ${n} 条`), next);
}

function clearSilent() {
  live.silent.close();
  $('silentConfirmed').checked = false;
  $('silentTested').checked = false;
  $('silentMode').value = 'pilot';
}

function syncSilentBatchCheck() {
  $('silentTested').disabled = busy || storageBroken || $('silentMode').value !== 'batch';
}

function syncDetectedOwner() {
  const owner = live.owner || state?.job?.owner || null;
  if (owner && !$('silentAccount').value.trim()) $('silentAccount').value = owner;
  const pill = $('accountPill');
  if (pill) {
    pill.hidden = false;
    pill.textContent = owner ? `ACCT ${owner}${live.ownerLabel ? ' · ' + live.ownerLabel : ''}` : 'ACCT 未识别';
  }
}

function syncInputs() {
  clearSilent();
  for (const k of ['target', 'text', 'format', 'order', 'commentStyle']) {
    if ($(k)) $(k).value = state[k] ?? (k === 'commentStyle' ? 'rank' : '');
  }
  $('aliases').value = JSON.stringify(state.aliases, null, 2);
  $('policy').value = state.job?.policy === 'collection' ? 'collection' : 'ranked';
  $('displayOrder').value = state.job?.displayOrder || 'newest';
  if ($('commentStyle') && state.job?.commentStyle) $('commentStyle').value = state.job.commentStyle;
  syncDetectedOwner();
}

function syncFilterButtons() {
  $('reviewFilter').value = filter;
  const bar = $('filterTabs');
  const buttons = bar?.querySelectorAll?.('[data-filter]');
  if (buttons) {
    for (const b of buttons) {
      const active = b.getAttribute('data-filter') === filter;
      b.className = 'filter-link' + (active ? ' active' : '');
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }
}

function renderParseSummary() {
  const box = $('parseSummary');
  const goBtn = $('goToReview');
  if (!box) return;
  const rows = state.rows || [];
  if (goBtn) goBtn.hidden = !rows.length;
  if (!rows.length) { box.hidden = true; box.replaceChildren(); return; }
  const issues = rows.filter(r => r.parseIssue);
  box.hidden = false;
  box.className = 'parse-summary' + (issues.length ? ' has-errors' : '');
  box.replaceChildren();
  const msg = issues.length
    ? `已解析 ${rows.length} 条，其中 ${issues.length} 条存在字段/格式问题（如 #${issues[0].rank}：${issues[0].parseIssue}）。`
    : `已解析 ${rows.length} 条榜单记录，格式无错误。可进入「II. 校对」核对匹配。`;
  box.append(el('span', msg));
}

function renderReviewLockBanner() {
  const box = $('reviewLockBanner');
  if (!box) return;
  box.replaceChildren();
  if (!isLocked()) { box.hidden = true; return; }
  box.hidden = false;
  if (state.job) {
    const j = state.job;
    const msg = canReleasePlan(j)
      ? `写入计划已冻结（${j.policy === 'ranked' ? '严格排名' : '普通收藏'} · ${j.items.length} 条，尚未写入），候选与字段当前只读。`
      : `当前已有执行中的写入计划（${j.items.length} 条），II. 校对已锁定只读以防止计划漂移。如需调整顺序或替换，请前往「III. 执行」，或于「设置」清除任务。`;
    box.append(el('span', msg));
    const acts = el('div', undefined, 'lock-banner-actions');
    acts.append(btn('前往 III. 执行 →', () => setStage('execute'), 'rule-btn'));
    if (canReleasePlan(j) && !busy && !storageBroken) {
      acts.append(btn('解除未执行计划并返回编辑', () => exclusive(async () => {
        if (!await askConfirm('解除尚未发送写入的计划，保留匹配结果？', { title: '解除计划' })) return;
        state.job = null;
        await persist();
        status('已解除计划，可继续选择候选与编辑字段', 'ready');
      }), 'ink-btn'));
    }
    box.append(acts);
    return;
  }
  box.append(el('span', busy ? '后台请求进行中，暂锁定审核改选；可点击顶部「暂停」中断。' : '工作区存储已只读锁定，请先解决异常。'));
}

function renderInspector(row) {
  const root = $('inspector');
  if (!root) return;
  const locked = isLocked();
  const commentStyle = $('commentStyle')?.value || state.commentStyle || 'rank';
  const sig = row
    ? JSON.stringify([
        row.key, row.rank, row.artist, row.title, row.year, row.edition, row.note, row.url,
        row.parseIssue, row.sourceIssue, row.searchState, row.selected, row.suggestedId,
        row.recommendation, row.error, row.decisionReasons, row.searchPaused,
        (row.candidates || []).map(c => [c.id, c.score, c.source, c.year, c.edition, c.ratingCount, c.groupRatingCount]),
        locked, busy, !!state.job, commentStyle,
      ])
    : 'EMPTY';

  if (sig === lastRenderedInspectorSig) return;
  lastRenderedInspectorSig = sig;
  root.replaceChildren();

  if (!row) {
    root.append(el('div', '在左侧索引中点选或按 ↑↓ 浏览任意条目，在此核对标本档案与字段证据。', 'empty-state'));
    return;
  }

  const wrap = el('div', undefined, 'dossier-swap');
  const selectedCand = row.selected ? row.candidates?.find(c => c.id === row.selected) : row.candidates?.[0] || null;
  const badge = rowBadgeSpec(row);

  // Specimen accession header
  const acc = el('p', undefined, 'dossier-acc');
  acc.append(
    el('span', `SPECIMEN NO. ${String(row.rank).padStart(2, '0')} · ARCHIVE PROOF`),
    evidenceBadge(badge.text, badge.tone, '', `ins-${row.key}-${badge.text}`)
  );
  wrap.append(acc);

  // Monumental weight-400 serif specimen heading + italic artist
  const heading = el('div');
  heading.append(
    el('h3', row.title || '(缺少专辑名)', 'dossier-title'),
    el('p', [row.artist || '(缺少艺人)', row.year, row.edition].filter(Boolean).join(' · '), 'dossier-artist')
  );
  wrap.append(heading);

  // Horizontal Spec Data Ruler (top & bottom rules, tabular numerals)
  const ruler = el('dl', undefined, 'spec-ruler');
  const addMetric = (label, value) => {
    const box = el('div');
    box.append(el('dt', label), el('dd', value));
    ruler.append(box);
  };
  addMetric('SCORE', selectedCand ? `${selectedCand.score ?? '—'}` : '—');
  addMetric('YEAR', selectedCand?.year || row.year || '未知');
  addMetric('RATINGS', selectedCand ? formatRating(selectedCand) : '—');
  addMetric('SOURCE', selectedCand ? sourceLabel(selectedCand) : '未搜索');
  wrap.append(ruler);

  // 4-Dimension Match Verification Micro-Bars
  const dims = el('ul', undefined, 'dim-bars');
  for (const d of computeDimChecks(row, selectedCand)) {
    const li = el('li');
    const track = el('div', undefined, 'dim-track');
    track.append(el('span', undefined, 'dim-fill is-' + d.state));
    const meta = el('div', undefined, 'dim-meta');
    meta.append(el('span', d.label), el('b', d.text));
    li.append(track, meta);
    dims.append(li);
  }
  wrap.append(dims);

  if (row.parseIssue) wrap.append(el('div', row.parseIssue, 'error-banner'));
  if (row.error) wrap.append(el('div', row.error, 'error-banner'));
  if (row.recommendation) wrap.append(el('p', row.recommendation, 'micro-note'));
  if (row.searchState === 'suggested' && !locked) {
    const suggested = row.candidates.find(c => c.id === row.suggestedId && c.source === 'detail');
    if (suggested) wrap.append(btn('采纳此推荐', async () => {
      if (!editable(row) || row.searchState !== 'suggested' || row.suggestedId !== suggested.id) return;
      row.selected = suggested.id;
      row.suggestedId = null;
      row.searchState = 'manual';
      await persist({rowIndex: state.rows.indexOf(row)});
      render();
    }, 'rule-btn suggested-action'));
  }

  // Transparent Douban Comment Proof Strip (always visible without scrolling)
  const commentSec = el('div', undefined, 'comment-strip');
  const styleSelect = el('select', undefined, 'leaf-select comment-inline-select');
  styleSelect.setAttribute('aria-label', '写入豆瓣评语格式');
  for (const [val, label] of [['rank', '仅排名 #N（默认）'], ['full', '#N | 艺人 — 专辑'], ['note-only', '仅备注 / 留空']]) {
    const opt = el('option', label);
    opt.value = val;
    styleSelect.append(opt);
  }
  styleSelect.value = commentStyle;
  styleSelect.disabled = locked;
  styleSelect.addEventListener('change', async () => {
    if (isLocked()) return;
    state.commentStyle = styleSelect.value;
    if ($('commentStyle')) $('commentStyle').value = state.commentStyle;
    await persist();
    render();
  });
  const previewText = noteFor(row, {commentStyle});
  const commentRow = el('div', undefined, 'comment-strip-main');
  commentRow.append(
    el('span', '将写评语', 'comment-strip-label'),
    el('code', previewText || '（留空）', 'comment-proof-code' + (previewText ? '' : ' is-empty'))
  );
  commentSec.append(commentRow, styleSelect);
  wrap.append(commentSec);

  // Section 1: Candidate Archive Plates
  const candSec = el('div', undefined, 'dossier-section');
  const candHead = el('div', undefined, 'dossier-kicker');
  candHead.append(el('span', `CANDIDATES · 候选档案 (${row.candidates?.length || 0})`));
  if (locked) candHead.append(el('span', state.job ? '计划已冻结 · 只读' : '操作进行中 · 只读'));
  candSec.append(candHead);

  if (row.candidates?.length) {
    const list = el('div', undefined, 'candidate-list');
    for (const c of row.candidates) {
      list.append(buildCandidatePlate(row, c, {
        locked,
        radioName: `inspect-${row.key}`,
        onSelect: async cand => {
          if (!editable(row) || cand.source === 'search-card' || !row.candidates.some(x => x.id === cand.id)) return;
          row.selected = cand.id;
          row.suggestedId = null;
          row.searchState = 'manual';
          await persist({rowIndex: state.rows.indexOf(row)});
          render();
        },
      }));
    }
    candSec.append(list);
  } else {
    candSec.append(el('p', '暂无候选。点击「搜索待处理」或在下方粘贴真实豆瓣音乐条目 URL。', 'micro-note'));
  }
  wrap.append(candSec);

  // Section 2: Manual Intervention
  if (!locked) {
    const actSec = el('div', undefined, 'dossier-section');
    actSec.append(el('div', 'MANUAL OVERRIDE · 人工核对', 'dossier-kicker'));

    const urlBar = el('div', undefined, 'manual-url-row');
    const urlInput = el('input', undefined, 'leaf-input mono');
    urlInput.placeholder = '粘贴豆瓣音乐条目 URL（music.douban.com/subject/...）';
    urlInput.value = row.url || '';
    urlInput.setAttribute('aria-label', '粘贴真实音乐条目 URL');
    const verifyUrlBtn = btn('核对 URL', () => {
      if (!editable(row)) return;
      return exclusive(async () => {
        const token = observe(state, row);
        const c = await live.detail(urlInput.value);
        if (!isCurrent(token)) throw Error('审核记录已变化，丢弃旧结果');
        const m = match({...row, url: c.url}, [...row.candidates.filter(x => x.id !== c.id), c], state.aliases);
        Object.assign(row, m, {selected: null, searchState: 'review', url: c.url, error: '', reusedHint: false, ignoreRemembered: true});
        delete row.searchCheckpoint;
        row.searchPaused = false;
        await persist({rowIndex: state.rows.indexOf(row)});
        status('已核对真实详情；请手动选择正确版本');
      });
    }, 'rule-btn');
    urlBar.append(urlInput, verifyUrlBtn);
    actSec.append(urlBar);

    const actions = el('div', undefined, 'dossier-actions');
    actions.append(
      btn('重新搜索', () => {
        if (!editable(row)) return;
        return exclusive(async () => {
          delete state.cache[cacheKey(row, state.aliases)];
          Object.assign(row, {ignoreRemembered: true, reusedHint: false, url: '', selected: null,
            suggestedId: null, searchState: 'pending', candidates: [], error: '', recommendation: '',
            searchPaused: false, decisionReasons: [], searchTrace: []});
          delete row.searchCheckpoint;
          await persist({rowIndex: state.rows.indexOf(row)});
          if (!row.parseIssue) await searchRow(row, {forceFreshSearch: true});
        });
      }, 'rule-btn'),
      btn('跳过此项', async () => {
        if (!editable(row)) return;
        row.selected = null;
        row.suggestedId = null;
        row.searchState = 'skipped';
        row.searchPaused = false;
        delete row.searchCheckpoint;
        await persist({rowIndex: state.rows.indexOf(row)});
        render();
      }, 'quiet-btn'),
      link(
        musicSearchUrl(`${row.artist} ${row.title}`),
        '豆瓣手动搜索 ↗',
        'quiet-link'
      )
    );
    actSec.append(actions);
    wrap.append(actSec);
  }

  // Section 3: Collapsible Source Field Editor (keeps specimen placard clean and calm)
  const fieldSec = el('div', undefined, 'dossier-section');
  const editDetails = el('details', undefined, 'hairline-disclosure compact');
  editDetails.open = !!row.parseIssue;
  editDetails.append(el('summary', '编辑原始条目字段与备注（修改非备注将重置候选）'));
  const grid = el('div', undefined, 'edit-grid');
  const fields = [
    ['artist', 'ARTIST · 艺术家', false],
    ['title', 'TITLE · 专辑名', false],
    ['year', 'YEAR · 年份', false],
    ['edition', 'EDITION · 版本/介质', false],
    ['note', 'NOTE · 附加备注', true],
  ];
  for (const [k, label, span2] of fields) {
    const fg = el('label', undefined, 'field-group' + (span2 ? ' span-2' : ''));
    fg.append(el('span', label));
    const input = el('input', undefined, 'leaf-input');
    input.value = row[k] || '';
    input.placeholder = label;
    input.setAttribute('aria-label', label);
    input.disabled = locked;
    input.addEventListener('change', async () => {
      if (!editable(row)) return;
      row[k] = input.value.trim();
      row.parseIssue = [
        inputIssue(row.artist, row.title),
        row.sourceIssue,
        row.year && !/^(?:19|20)\d{2}$/.test(row.year) ? '年份无效' : '',
      ].filter(Boolean).join('；');
      if (k !== 'note') {
        row.url = '';
        row.reusedHint = false;
        row.ignoreRemembered = false;
        row.selected = null;
        row.candidates = [];
        row.searchState = 'pending';
        row.suggestedId = null;
        row.recommendation = '';
        row.error = '';
        row.searchPaused = false;
        row.decisionReasons = [];
        row.searchTrace = [];
        delete row.searchCheckpoint;
      }
      await persist({rowIndex: state.rows.indexOf(row)});
      render();
    });
    fg.append(input);
    grid.append(fg);
  }
  editDetails.append(grid);
  if (row.sourceIssue) {
    editDetails.append(el('p', '请修正原始 CSV 或选择明确的无表头模式后重新解析；编辑字段不会消除结构错误。', 'micro-note'));
  }
  if (row.raw) editDetails.append(el('p', row.raw, 'raw-line'));
  fieldSec.append(editDetails);
  wrap.append(fieldSec);

  root.append(wrap);
}

function renderRowsList() {
  const rs = state.rows;
  const shown = filterRows(rs, filter);
  page = Math.min(page, Math.max(0, Math.ceil(shown.length / PAGE) - 1));
  paging('rowPaging', shown.length, page, p => { page = p; });

  const slice = shown.slice(page * PAGE, (page + 1) * PAGE);
  if (!slice.some(r => r.key === activeRowKey)) {
    activeRowKey = slice[0]?.key || null;
  }

  const container = $('rows');
  const locked = isLocked();

  if (!slice.length) {
    rowNodeCache.clear();
    container.replaceChildren(el('p', rs.length ? '当前筛选条件下没有条目。' : '尚未导入榜单。可在「I. 导入」粘贴文本或导入文件。', 'empty-state'));
    renderInspector(null);
    return;
  }

  const realDom = typeof container.insertBefore === 'function';
  if (!realDom) {
    container.replaceChildren();
    for (const r of slice) {
      container.append(buildRowElement(r, {
        inspected: r.key === activeRowKey,
        locked,
        onInspect: key => { activeRowKey = key; render(); },
        onSelectCandidate: async cand => {
          if (!editable(r) || cand.source === 'search-card' || !r.candidates.some(x => x.id === cand.id)) return;
          r.selected = cand.id;
          r.suggestedId = null;
          r.searchState = 'manual';
          await persist({rowIndex: state.rows.indexOf(r)});
          render();
        },
      }));
    }
  } else {
    const nextKeys = new Set(slice.map(r => r.key));
    for (const [k, entry] of rowNodeCache) {
      if (!nextKeys.has(k)) {
        entry.node.remove();
        rowNodeCache.delete(k);
      }
    }
    for (const child of [...container.children]) {
      if (!child.getAttribute?.('data-row-key')) child.remove();
    }
    let cursor = container.firstElementChild;
    for (const r of slice) {
      const inspected = r.key === activeRowKey;
      const fp = rowFingerprint(r, inspected, locked);
      let entry = rowNodeCache.get(r.key);
      if (!entry || entry.fp !== fp) {
        const fresh = buildRowElement(r, {
          inspected,
          locked,
          onInspect: key => {
            if (activeRowKey === key) return;
            activeRowKey = key;
            renderRowsList();
          },
          onSelectCandidate: async cand => {
            if (!editable(r) || cand.source === 'search-card' || !r.candidates.some(x => x.id === cand.id)) return;
            r.selected = cand.id;
            r.suggestedId = null;
            r.searchState = 'manual';
            await persist({rowIndex: state.rows.indexOf(r)});
            render();
          },
        });
        if (entry?.node?.parentNode === container) {
          container.replaceChild(fresh, entry.node);
          if (cursor === entry.node) cursor = fresh;
        }
        entry = {node: fresh, fp};
        rowNodeCache.set(r.key, entry);
      }
      if (entry.node !== cursor) {
        container.insertBefore(entry.node, cursor);
      } else {
        cursor = cursor?.nextElementSibling || null;
      }
    }
  }

  const activeRow = slice.find(r => r.key === activeRowKey) || null;
  renderInspector(activeRow);
}

function renderQueue() {
  const queueRoot = $('queue');
  const progressRoot = $('queueProgress');
  queueRoot.replaceChildren();
  if (progressRoot) progressRoot.replaceChildren();

  const j = state.job;
  if (!j) {
    $('queuePaging').replaceChildren();
    prevVerifiedIds.clear();
    initializedVerifiedSet = false;
    queueRoot.append(el('p', '完成「II. 校对」并冻结计划后，队列条目与执行状态将显示在此处。', 'empty-state'));
    return;
  }

  const total = j.items.length;
  const doneCount = j.items.filter(i => ['verified', 'existing'].includes(i.state)).length;
  const pct = total ? Math.round((doneCount / total) * 100) : 0;

  if (progressRoot) {
    const track = el('div', undefined, 'progress-track');
    const fill = el('div', undefined, 'progress-fill');
    if (fill.style) fill.style.width = `${pct}%`;
    track.append(fill);
    progressRoot.append(track, el('span', `${doneCount}/${total} (${pct}%)`, 'mono'));
  }

  if (j.verification && !j.verification.complete) {
    queueRoot.append(el('div', '本轮核验未完成；未更新项仍为历史观察。', 'error-banner'));
  }

  const metaStrip = el('div', undefined, 'queue-meta-strip');
  metaStrip.append(el('span', `目标：${j.target} · ${total} 个去重条目 · ${j.owner || '尚未绑定账户'}`));
  const links = el('div', undefined, 'queue-meta-links');
  links.append(link(listUrl(j.target), '打开目标豆列 ↗', 'quiet-link'));
  const owner = accountId(j.owner);
  if (owner) links.append(link('https://www.douban.com/people/' + owner + '/', '打开账户主页核对动态 ↗', 'quiet-link'));
  metaStrip.append(links);
  queueRoot.append(metaStrip);

  const newlyVerified = new Set();
  for (const it of j.items) {
    if (it.state === 'verified') {
      if (initializedVerifiedSet && !prevVerifiedIds.has(it.id)) newlyVerified.add(it.id);
      prevVerifiedIds.add(it.id);
    } else {
      prevVerifiedIds.delete(it.id);
    }
  }
  initializedVerifiedSet = true;

  const activeIdx = j.items.findIndex(i => ['sending', 'submitted'].includes(i.state));
  queuePage = Math.min(queuePage, Math.max(0, Math.ceil(total / PAGE) - 1));
  paging('queuePaging', total, queuePage, p => { queuePage = p; });

  for (const [offset, i] of j.items.slice(queuePage * PAGE, (queuePage + 1) * PAGE).entries()) {
    const idx = queuePage * PAGE + offset;
    const d = el('div', undefined, 'queue-item' + (idx === activeIdx ? ' is-active-step' : ''));
    const left = el('div');
    const displayName = `#${i.rank} ${i.title}${i.matchedTitle && (i.matchedTitle !== i.title || i.matchedArtist !== i.artist) ? ' → ' + (i.matchedArtist || '') + ' — ' + i.matchedTitle : ''}`;
    left.append(el('strong', displayName, 'queue-item-title'));

    const meta = el('div', undefined, 'queue-item-meta');
    const bSpec = queueBadgeSpec(i);
    meta.append(
      evidenceBadge(bSpec.text, bSpec.tone, newlyVerified.has(i.id) ? 'just-verified' : '', `q-${i.id}-${bSpec.text}`),
      el('span', `尝试 ${i.attempts} 次`, 'mono')
    );
    if (i.observation) {
      meta.append(el('span', `观察 ${i.observation.result} · ${new Date(i.observation.at).toLocaleTimeString([], {hour12: false})}`, 'mono'));
    }
    left.append(meta);
    left.append(el('p', i.note ? `评语：${i.note}` : '评语：（留空）', 'queue-item-note'));

    const right = el('div');
    right.append(el('p', i.message || '等待执行', 'queue-item-msg'));
    const actions = el('div', undefined, 'queue-item-actions');
    actions.append(
      link(i.url, '打开条目 ↗', 'quiet-link'),
      btn('复制排名备注', async () => {
        if (!i.note) {
          status('该条目评语为空，无需复制');
          return;
        }
        try {
          await navigator.clipboard.writeText(i.note);
          status('排名备注已复制');
        } catch {
          status('复制失败，请导出报告读取备注');
        }
      })
    );

    if (!busy && !storageBroken && j.planVersion === PLAN_VERSION && !j.repair && ['failed', 'uncertain', 'sending', 'submitted'].includes(i.state)) {
      actions.append(btn('人工核实后允许重试', async () => {
        if (busy || storageBroken || !state.job?.items.includes(i)) return;
        if (!await askConfirm('请先在豆瓣确认该条目未被添加、原操作已结束。确定允许重新尝试？', { title: '人工重试确认' })) return;
        if (state.job.policy === 'ranked') {
          await exclusive(async () => {
            const job = state.job;
            const s = await orderedSnapshot(live, job.target);
            authorizeRankedRetry(job, s, i.id);
            job.audit = strictAudit(job, s);
            await persist();
            status(i.state === 'verified' ? '已核验该条目在豆列中' : '已允许重试，请点击「执行 / 恢复任务」');
          });
        } else {
          i.state = 'pending';
          i.message = '用户明确授权重试；仍会先核验成员';
          await persist();
          render();
        }
      }));
    }

    if (!busy && !storageBroken && j.policy === 'ranked' && !j.repair && ['sending', 'submitted', 'uncertain'].includes(i.state)) {
      actions.append(btn('确认操作已结束 · 核验供修复', () => exclusive(async () => {
        if (!state.job.items.includes(i) || !await askConfirm('请先确认旧的远程提交已结束，不会再迟到写入。本操作只读取豆列，不授权重发。继续？', { title: '只读核验确认' })) return;
        const job = state.job;
        const s = await orderedSnapshot(live, job.target);
        settleForRepair(job, s, i.id);
        await persist();
        status('已核验该项，未重发；可生成修复计划');
      })));
    }

    if (!busy && !storageBroken && j.policy !== 'ranked' && ['sending', 'submitted', 'uncertain'].includes(i.state)) {
      actions.append(btn('确认操作已结束 · 只读结清', () => exclusive(async () => {
        if (!state.job.items.includes(i) || !await askConfirm('确认旧提交已经结束，不会再迟到写入？只读取豆列，不授权重发。', { title: '只读结清确认' })) return;
        const job = state.job;
        settleCollection(job, await live.snapshot(job.target), i.id);
        await persist();
        status('已结清，未重发');
      })));
    }

    right.append(actions);
    d.append(left, right);
    queueRoot.append(d);
  }
}

function renderRepair() {
  const root = $('repairPanel');
  root.replaceChildren();
  const j = state.job;
  if (!j || j.policy !== 'ranked') return;

  root.append(el('p', 'REPAIR & PLAN CONTROL', 'eyebrow'));
  root.append(el('h3', '计划管理与顺序修复'));
  root.append(el('p', `严格排名 · ${j.displayOrder === 'newest' ? '最新优先 / 倒序写入' : '最早优先 / 正序写入'} · 原始排名不变`, 'micro-note'));

  if (j.audit && (!j.audit.orderOK || j.audit.reconcileError)) {
    root.append(el('div', `顺序或成员不一致：缺失 ${j.audit.missing?.length ?? '未知'}、额外 ${j.audit.extra?.length ?? '未知'}${j.audit.reconcileError ? ' · ' + j.audit.reconcileError : ''}`, 'error-banner'));
  }

  if (busy || storageBroken) return;
  if (j.planVersion !== PLAN_VERSION) {
    root.append(el('p', '历史计划仅可核验、导出及结清未确认项；不可继续执行或修复。', 'error-banner'));
    return;
  }

  if (j.repair) {
    const p = j.repair;
    root.append(el('strong', `待修复：需手动移除 ${p.remove.length} 条，之后待添加 ${p.append.length} 条。`));
    root.append(el('p', '先导出报告备份。只在目标豆列中手动移除下列条目；工具不会自动删除。保留序列完全一致后点击核验完成。', 'micro-note'));
    const d = el('details', undefined, 'hairline-disclosure');
    d.append(el('summary', `展开完整移除清单 (${p.remove.length} 条)`));
    for (const id of p.remove) {
      const old = j.items.find(i => i.id === id);
      const line = el('div', undefined, 'history-row');
      line.append(el('span', `#${old?.rank || '?'}`, 'mono'), el('span', old?.title || ''), link(subjectUrl(id), id, 'mono'));
      d.append(line);
    }
    root.append(d);

    const actions = el('div', undefined, 'repair-actions');
    actions.append(
      btn('核验手动修复并更新计划', () => exclusive(async () => {
        const s = await orderedSnapshot(live, j.target);
        const replacement = p.replacement;
        finishRepair(j, s);
        if (replacement) {
          const row = state.rows.find(r => r.rank === String(replacement.rank));
          if (row) {
            row.candidates = [...row.candidates.filter(c => c.id !== replacement.id), replacement.candidate];
            row.selected = replacement.id;
            row.searchState = 'manual';
            state.remembered = rememberApproved(state.remembered, [row]);
          }
        }
        await persist();
        status('修复计划已更新；请再次确认执行剩余任务');
      }), 'ink-btn'),
      btn('取消修复（保留原任务）', () => exclusive(async () => {
        if (!await askConfirm('取消只清除本地修复计划，不撤销已手动删除的条目。继续？', { title: '取消修复计划' })) return;
        j.repair = null;
        await persist();
        status('已取消；再次执行前会重新核验顺序');
      }), 'quiet-btn')
    );
    root.append(actions);
    return;
  }

  if (canReleasePlan(j)) {
    const relWrap = el('div', undefined, 'repair-actions');
    relWrap.append(btn('解除未执行计划，返回审核', () => exclusive(async () => {
      if (!await askConfirm('解除尚未发送写入的计划，保留匹配结果？', { title: '解除计划' })) return;
      state.job = null;
      await persist();
      setStage('review');
      status('已返回审核');
    }), 'rule-btn'));
    root.append(relWrap);
  }

  if (j.baseline === null) return;
  const form = el('div', undefined, 'repair-form');
  const rank = el('input', undefined, 'leaf-input mono');
  rank.placeholder = '要替换的原始排名（可留空，仅修顺序）';
  const url = el('input', undefined, 'leaf-input mono');
  url.placeholder = '正确豆瓣条目 URL';
  const previewBtn = btn('预览最小修复方案', () => exclusive(async () => {
    let replacement = null;
    if (rank.value.trim() || url.value.trim()) {
      const r = state.rows.find(x => x.rank === rank.value.trim());
      if (!r) throw Error('找不到原排名');
      const c = await live.detail(url.value.trim());
      if (!await askConfirm(`确认替换 #${r.rank} ${r.artist} — ${r.title} 为 ${c.artist} — ${c.title} (${c.year})？`, { title: '条目替换确认' })) return;
      replacement = {rank: r.rank, id: c.id, url: c.url, candidate: c};
    }
    const s = await orderedSnapshot(live, j.target);
    const p = previewRepair(j, s, replacement);
    if (!await askConfirm(`保留 ${p.keep.length} 条；需手动移除 ${p.remove.length} 条；后续待添加 ${p.append.length} 条。将冻结修复计划，不会自动删除。继续？`, { title: '冻结修复方案' })) return;
    acceptRepair(j, p);
    await persist();
    status('修复预览已保存；请检查移除清单');
  }), 'rule-btn');
  form.append(rank, url, previewBtn);
  root.append(form);
}

function render() {
  const rs = state.rows;
  const selected = rs.filter(r => r.selected).length;
  const pendingReview = rs.filter(r => !r.selected && r.searchState !== 'skipped').length;
  $('search').textContent = rs.some(r => r.searchState === 'pending' && (r.searchPaused || r.searchCheckpoint))
    ? '继续搜索' : '搜索待处理';
  const verified = state.job?.items.filter(i => ['verified', 'existing'].includes(i.state)).length || 0;

  const folio = $('heroCounter');
  if (folio) {
    folio.textContent = state.job
      ? `${String(verified).padStart(2, '0')}/${String(state.job.items.length).padStart(2, '0')}`
      : String(rs.length).padStart(2, '0');
  }

  $('stats').replaceChildren(...[
    ['输入', rs.length, ''],
    ['已选', selected, ''],
    ['待审', pendingReview, pendingReview ? 'is-review' : ''],
    ['核验', verified, verified ? 'is-verified' : ''],
  ].map(([label, v, cls]) => {
    const d = el('div', undefined, 'metric' + (cls ? ' ' + cls : ''));
    d.append(el('span', label), el('strong', v));
    return d;
  }));

  const bImp = $('badgeImport'), bRev = $('badgeReview'), bExe = $('badgeExecute');
  if (bImp) { bImp.hidden = !rs.length; bImp.textContent = String(rs.length); }
  if (bRev) { bRev.hidden = !rs.length; bRev.textContent = pendingReview ? `待${pendingReview}` : `${selected}/${rs.length}`; }
  if (bExe) { bExe.hidden = !state.job; bExe.textContent = state.job ? `${verified}/${state.job.items.length}` : '0'; }

  for (const id of [
    'parse', 'autoSearch', 'acceptBest', 'file',
    'format', 'order', 'commentStyle', 'saveAliases', 'search', 'retrySearch', 'cache',
    'plan', 'target', 'text', 'aliases', 'policy', 'displayOrder', 'importKnowledge',
  ]) if ($(id)) $(id).disabled = isLocked();
  $('historicalPreview').disabled = busy;

  for (const id of ['run', 'verify']) $(id).disabled = busy || storageBroken || !state.job;
  $('autoRun').disabled = busy || storageBroken || (!state.job && !selected);
  $('autoRun').hidden = !!state.job;
  $('pause').disabled = !busy;
  $('fastMode').disabled = busy;
  $('silentPanel').hidden = false;
  for (const id of ['silentAccount', 'silentConfirmed', 'silentMode', 'detectAccount']) {
    $(id).disabled = busy || storageBroken;
  }
  syncSilentBatchCheck();
  $('displayOrder').disabled = isLocked() || $('policy').value !== 'ranked';
  $('diagnose').disabled = busy || storageBroken;
  $('reset').disabled = busy || storageBroken;
  $('resetKeepCache').disabled = busy || storageBroken;
  $('reveal').hidden = false;

  syncDetectedOwner();
  syncFilterButtons();
  renderParseSummary();
  renderReviewLockBanner();
  renderRowsList();
  renderQueue();
  renderAuditLedgerView($('auditLedger'), state.job);
  renderRepair();
}

async function exclusive(fn) {
  if (busy || storageBroken) return;
  stopCooldownTimer();
  busy = true;
  paused = false;
  setStatusDot('busy');
  render();
  try {
    await fn();
  } catch (e) {
    if (e.storageStop) storageBroken = true;
    const until = e.cooldownUntil || await live.traffic.cooldownUntil().catch(() => 0);
    if (until > Date.now()) {
      startCooldownTimer(until, '已停止：' + (e.message || e).split('；')[0], e.code === 'restricted');
    } else if (e.searchPaused) {
      status(e.message + '。已保存搜索断点，可点击「继续搜索」。', 'warn');
    } else {
      status('已停止：' + (e.message || e) + (e.diagnostic ? '（结构诊断已记录，可导出报告 JSON 查看）' : ''), 'error');
    }
  } finally {
    busy = false;
    render();
  }
}

async function initialize() {
  initTheme();
  if (!navigator.locks) {
    status('浏览器不支持 Web Locks，停止以避免多窗口冲突', 'error');
    return;
  }
  navigator.locks.request('doulist-workspace-single-writer', {ifAvailable: true}, async lock => {
    if (!lock) {
      status('另一个豆列工坊窗口已打开。请关闭此页，使用原窗口。', 'error');
      return;
    }
    try {
      state = await load();
    } catch (e) {
      storageBroken = true;
      for (const id of [
        'parse', 'autoSearch', 'acceptBest', 'file',
        'search', 'plan', 'run', 'autoRun', 'verify', 'diagnose', 'reset', 'resetKeepCache',
        'importKnowledge', 'detectAccount',
      ]) if ($(id)) $(id).disabled = true;
      $('exportLocal').onclick = async () => {
        try {
          download('doulist-recovery-diagnostic.json', JSON.stringify(await exportLocal(), null, 2), 'application/json');
          status('已导出只读恢复诊断');
        } catch (err) {
          status('数据库无法导出：' + err.message, 'error');
        }
      };
      status('数据库启动失败，已禁止写入；可尝试导出本地数据库诊断：' + e.message, 'error');
      return;
    }

    syncInputs();
    if (state.job) setStage('execute');
    else if (state.rows.length) setStage('review');
    else setStage('import');
    render();
    wire();

    const until = await live.traffic.cooldownUntil().catch(() => 0);
    if (until > Date.now()) {
      startCooldownTimer(until, '上次会话留有冷却');
    } else {
      status(state.job ? '已恢复本地任务；未自动发送请求。' : '准备就绪', 'ready');
    }
    await new Promise(r => { lockRelease = r; });
  }).catch(e => status(e.message, 'error'));
}

function pilotStatus(j) {
  const n = live.silent.attempts;
  return `单条试运行结束（原生提交尝试 ${n} 次）。${j.items.some(i => ['sending', 'submitted', 'uncertain'].includes(i.state)) ? '存在未确认写入，先核验，勿重发。' : ''}请核对豆列成员及个人动态（留意延迟发布）；只有确认同一账户网页添加未发动态，才选择继续批量。未自动核验动态。`;
}

function parseCurrentInput() {
  if (state.job) throw Error('已有写入计划');
  state.text = $('text').value;
  if (state.text.length > 2000000) throw Error('文本超过大小限制');
  state.format = $('format').value;
  state.order = $('order').value;
  const rows = parse(state.text, {format: state.format, order: state.order});
  if (rows.length > 1000) throw Error('本地工作区上限 1000 行；请拆分');
  state.rows = rows;
  activeRowKey = rows[0]?.key || null;
  page = 0;
  return rows;
}

async function searchRow(row, {forceFreshSearch = false} = {}) {
  const rowIndex = state.rows.indexOf(row);
  status(`搜索 #${row.rank} ${row.artist} — ${row.title}`, 'busy');
  let token = observe(state, row);
  const checkCurrent = () => {
    if (!isCurrent(token)) throw Object.assign(Error('审核记录已变化，丢弃旧搜索结果'), {staleSearch: true});
  };
  try {
    const result = await resolveCandidates(state, row, live, {
      historicalPreview: $('historicalPreview').checked === true,
      forceFreshSearch,
      onCheckpoint: async checkpoint => {
        checkCurrent();
        row.searchCheckpoint = checkpoint;
        await persist({rowIndex});
        token = observe(state, row);
      },
    });
    checkCurrent();
    delete row.searchCheckpoint;
    Object.assign(row, result, {error: '', searchPaused: false});
    await persist({rowIndex});
    status('搜索完成，请复核候选', 'ready');
  } catch (e) {
    if (e.storageStop || e.staleSearch) throw e;
    checkCurrent();
    row.searchPaused = !!(e.searchPaused || e.trafficStop || row.searchCheckpoint);
    row.searchState = row.searchPaused || e.code === 'login' ? 'pending' : 'failed';
    row.error = e.message;
    await persist({rowIndex});
    if (row.searchPaused) e.searchPaused = true;
    throw e;
  }
}

async function searchPendingRows() {
  const pendingCount = state.rows.filter(r => r.searchState === 'pending' && !r.parseIssue).length;
  if (!pendingCount) {
    status('没有待搜索条目（如需重搜失败项，请先点「重试失败项」或右侧「重新搜索」）');
    return;
  }
  for (const r of state.rows) {
    if (paused) break;
    if (r.searchState !== 'pending' || r.parseIssue) continue;
    await searchRow(r);
    render();
  }
  status(paused ? '搜索已暂停' : '搜索结束，请复核候选', paused ? 'warn' : 'ready');
}

async function createPlan({promptConfirm = true, autoRefreshDetail = false} = {}) {
  const target = listId($('target').value.trim());
  if (!target) throw Error('请先填写正确的豆列 URL 或数字 ID');
  let job;
  for (const r of state.rows) {
    if (!r.selected) continue;
    const sel = r.candidates.find(c => c.id === r.selected);
    if (sel?.source === 'version-summary' || (autoRefreshDetail && sel?.source === 'historical-approved')) {
      const c = await live.detail(subjectUrl(r.selected));
      r.candidates = r.candidates.map(x => (x.id === c.id ? c : x));
      if (autoRefreshDetail && c.id === r.selected) {
        r.searchState = 'manual';
        await persist({rowIndex: state.rows.indexOf(r)});
        continue;
      }
      r.selected = null;
      r.searchState = 'review';
      await persist({rowIndex: state.rows.indexOf(r)});
      if (!autoRefreshDetail) {
        status(`#${r.rank} 已补齐版本详情；请重新选择，尚未建立计划`, 'warn');
        return null;
      }
    }
  }
  const commentStyle = $('commentStyle')?.value || state.commentStyle || 'rank';
  state.commentStyle = commentStyle;
  state.mode = 'live';
  if ($('policy').value === 'ranked') {
    job = newStrictJob(state.rows, {target, mode: 'live', displayOrder: $('displayOrder').value, commentStyle});
    if (promptConfirm && !await askConfirm(`严格排名：${job.items.length} 条全部已选；${job.items.length > 200 ? '超长榜单可能接近或跨过单日写入上限（240次/24h）；建议先用1–5张测试，常规10–200张更合适。拆分将改变单一榜单的物理顺序。' : ''}实际写入从 #${job.items[0].rank} 到 #${job.items.at(-1).rank}。请确认所有条目，目标必须为空，且执行期间不在其他窗口或设备编辑。继续？`, { title: '建立严格排名计划' })) return null;
  } else {
    const items = buildQueue(state.rows, {commentStyle});
    if (!items.length) throw Error('没有已选择且完整的条目');
    const missing = state.rows.filter(r => !r.selected || r.parseIssue).length;
    const selected = state.rows.filter(r => r.selected).length;
    if (selected !== items.length) throw Error('多个源记录映射到同一条目或选择无效；请手动处理冲突，不能静默合并');
    if (promptConfirm && !await askConfirm(`普通收藏：${items.length} 个条目，${missing} 行未选择或不完整（将不写入），不保证顺序。继续？`, { title: '建立普通收藏计划' })) return null;
    job = {target, mode: 'live', policy: 'collection', planVersion: PLAN_VERSION, owner: null, createdAt: new Date().toISOString(), items};
  }
  state.target = target;
  state.job = job;
  clearSilent();
  state.remembered = rememberApproved(state.remembered, state.rows);
  await persist();
  setStage('execute');
  status('计划已保存；尚未发送写入请求。', 'ready');
  return job;
}

async function executeJob({promptConfirm = true} = {}) {
  try {
    const j = state.job;
    if (!j) throw Error('请先建立写入计划');
    if (j.planVersion !== PLAN_VERSION) throw Error('旧版计划仅允许核验/导出；请另建工作区重新审核，不能直接继续写入');
    if (j.mode && j.mode !== 'live') throw Error('旧模拟计划仅支持只读导出；请清除后按真实豆瓣重建计划');
    if (j.items.some(i => !i.identity && !['verified', 'existing'].includes(i.state))) {
      throw Error('旧计划缺少身份快照：只读核验/导出仍可使用；请勿直接继续写入。');
    }
    const fast = $('fastMode').checked === true;
    if (promptConfirm && !await askConfirm(`确认执行豆列 ${j.target} 的真实写入任务？\n${j.items.length} 条。${j.policy === 'ranked' ? '严格排名，目标必须满足当前计划连续前缀。' : ''}\n${j.items.length > 256 ? '实际账户容量未验证，站点拒绝时停止。\n' : ''}${fast ? '独占快速模式：每25条刷新完整快照，每次提交仍核验成员；请确认没有其他窗口或设备编辑。' : ''}`, { title: '执行真实写入' })) return;

    if (!$('silentAccount').value.trim() && live.owner) $('silentAccount').value = live.owner;
    const permit = live.silent.begin({
      owner: $('silentAccount').value,
      target: j.target,
      confirmed: $('silentConfirmed').checked === true,
      mode: $('silentMode').value,
      tested: $('silentTested').checked === true,
    });
    if (j.owner && j.owner !== permit.owner) throw Error('静默确认账户与冻结计划账户不一致');
    const pilot = permit.mode === 'pilot';
    const maxWrites = pilot ? 1 : Infinity;

    if (j.policy === 'ranked') {
      if (j.repair) throw Error('请先完成修复计划');
      await runStrict(j, live, async (_job, hint) => {
        await persist({jobOnly: true, ...hint});
        render();
      }, {
        exclusive: fast,
        blockSize: fast ? 25 : 10,
        maxWrites,
        paused: () => paused,
        delay: () => wait(400),
      });
      if (pilot) { status(pilotStatus(j), 'warn'); return; }
      status(
        paused ? '已暂停' : j.audit?.orderOK && !j.audit.reconcileError ? '添加时间序列与计划一致；备注状态见报告' : '任务未完成或顺序不一致；检查修复面板',
        paused ? 'warn' : j.audit?.orderOK && !j.audit.reconcileError ? 'ready' : 'error'
      );
      return;
    }

    const s = await live.snapshot(j.target);
    if (j.owner && j.owner !== s.owner) throw Error('登录账户与计划不一致');
    j.owner = s.owner;
    await persist();
    if (j.items.some(i => i.state === 'pending') && !s.complete) {
      throw Error('无法证明豆列完整，拒绝新写入；可先使用核验');
    }
    const outstanding = j.items.filter(i => !s.ids.includes(i.id) && i.state === 'pending').length;
    if (s.total + outstanding > 256 && !await askConfirm('豆瓣旧版帮助写有 256 条限制，但公开豆列存在更多成员。实际账户容量未验证。确认继续？若站点拒绝，将停止且不会绕过限制。', { title: '豆列容量提示' })) return;
    if (paused) return;
    let execution = live;
    if (fast) execution = sessionAdapter(live, j.target, s);
    await runQueue(j, execution, async (_job, hint) => {
      await persist({jobOnly: true, ...hint});
      render();
    }, {
      maxWrites,
      paused: () => paused,
      delay: () => wait(400),
    });
    if (pilot) { status(pilotStatus(j), 'warn'); return; }
    if (!paused && j.items.every(i => ['verified', 'existing'].includes(i.state))) {
      const final = await live.snapshot(j.target);
      if (final.owner !== j.owner) throw Error('最终核验账户变化');
      await verifyQueue(j, {contains: async (_target, id) => (final.ids.includes(id) ? 'present' : final.complete ? 'absent' : 'unknown')}, async () => { await persist(); }, {paused: () => false});
    }
    status(
      paused ? '已暂停，计划已保留' : j.items.every(i => ['verified', 'existing'].includes(i.state)) ? '全部成员已核验（备注未核验）' : '任务停止或有未确认项；检查写入日志'
    );
  } finally {
    clearSilent();
  }
}

async function importFileObject(f) {
  if (!f) return;
  if (f.size > 2 * 1024 * 1024) { status('文件超过 2 MB', 'error'); return; }
  const bytes = await f.arrayBuffer();
  let text;
  try { text = new TextDecoder('utf-8', {fatal: true}).decode(bytes); } catch { text = new TextDecoder('gb18030').decode(bytes); }
  state.text = text;
  $('text').value = text;
  await persist();
  status('文件已读入，请点击「解析榜单」或「解析并搜索匹配」', 'ready');
}

function wire() {
  const historicalPreview = $('historicalPreview');
  historicalPreview.checked = true;
  try { historicalPreview.checked = globalThis.localStorage?.getItem(HISTORICAL_PREVIEW_KEY) !== 'off'; } catch {}
  historicalPreview.onchange = () => {
    try { globalThis.localStorage?.setItem(HISTORICAL_PREVIEW_KEY, historicalPreview.checked ? 'on' : 'off'); } catch {}
  };
  $('silentMode').onchange = syncSilentBatchCheck;

  $('tabImport')?.addEventListener('click', () => setStage('import'));
  $('tabReview')?.addEventListener('click', () => setStage('review'));
  $('tabExecute')?.addEventListener('click', () => setStage('execute'));
  $('goToReview')?.addEventListener('click', () => setStage('review'));

  $('themeToggle')?.addEventListener('click', () => {
    const cur = document.documentElement?.getAttribute?.('data-theme') || 'light';
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });
  $('settingsToggle')?.addEventListener('click', () => openSettingsDrawer($('settingsDrawer')?.hidden !== false));
  $('settingsClose')?.addEventListener('click', () => openSettingsDrawer(false));
  $('settingsBackdrop')?.addEventListener('click', () => openSettingsDrawer(false));

  document.addEventListener?.('keydown', e => {
    if (e.key === 'Escape' && $('settingsDrawer') && !$('settingsDrawer').hidden) {
      openSettingsDrawer(false);
      return;
    }
    if (activeStage !== 'review') return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (!['ArrowDown', 'ArrowUp', 'j', 'k'].includes(e.key)) return;
    const shown = filterRows(state.rows, filter);
    const slice = shown.slice(page * PAGE, (page + 1) * PAGE);
    if (!slice.length) return;
    e.preventDefault();
    const curIdx = slice.findIndex(r => r.key === activeRowKey);
    const delta = e.key === 'ArrowDown' || e.key === 'j' ? 1 : -1;
    const nextIdx = Math.max(0, Math.min(slice.length - 1, (curIdx < 0 ? 0 : curIdx) + delta));
    const nextKey = slice[nextIdx]?.key;
    if (nextKey && nextKey !== activeRowKey) {
      activeRowKey = nextKey;
      renderRowsList();
      rowNodeCache.get(nextKey)?.node?.scrollIntoView?.({block: 'nearest'});
    }
  });

  const dropZone = $('dropZone');
  if (dropZone && typeof dropZone.addEventListener === 'function') {
    dropZone.addEventListener('dragover', e => { if (isLocked()) return; e.preventDefault?.(); dropZone.className = 'manuscript-wrap is-dragover'; });
    dropZone.addEventListener('dragleave', () => { dropZone.className = 'manuscript-wrap'; });
    dropZone.addEventListener('drop', e => {
      e.preventDefault?.();
      dropZone.className = 'manuscript-wrap';
      if (!editable()) return;
      const f = e.dataTransfer?.files?.[0];
      if (f) exclusive(() => importFileObject(f));
    });
  }

  $('reviewFilter').onchange = () => { filter = $('reviewFilter').value; page = 0; render(); };
  const filterButtons = $('filterTabs')?.querySelectorAll?.('[data-filter]');
  if (filterButtons) {
    for (const b of filterButtons) {
      b.addEventListener('click', () => {
        filter = b.getAttribute('data-filter') || 'all';
        page = 0;
        render();
      });
    }
  }

  for (const k of ['target', 'text', 'format', 'order', 'commentStyle']) {
    $(k)?.addEventListener('change', async () => {
      if (isLocked()) return;
      state[k] = $(k).value;
      await persist();
      if (k === 'commentStyle') render();
    });
  }

  $('file').onchange = () => {
    if (!editable()) return;
    const f = $('file').files[0];
    $('file').value = '';
    if (!f) return;
    return exclusive(() => importFileObject(f));
  };

  $('parse').onclick = () => exclusive(async () => {
    if (state.job) throw Error('已有写入计划');
    if (state.rows.length && !await askConfirm('重新解析会替换当前审核结果，继续？', { title: '重新解析确认' })) return;
    const rows = parseCurrentInput();
    await persist();
    const bad = rows.filter(r => r.parseIssue).length;
    if (rows.length && !bad) setStage('review');
    status(bad ? `已解析 ${rows.length} 行（${bad} 行存在格式问题，请核对）` : `已解析 ${rows.length} 行`, bad ? 'warn' : 'ready');
  });

  $('autoSearch').onclick = () => exclusive(async () => {
    if (state.job) throw Error('已有写入计划');
    const raw = $('text').value;
    if (!raw.trim() && !state.rows.length) throw Error('请先粘贴榜单内容或导入文件');
    if (!state.rows.length || raw !== state.text || $('format').value !== state.format || $('order').value !== state.order) {
      parseCurrentInput();
      await persist();
      render();
    }
    setStage('review');
    await searchPendingRows();
  });

  $('acceptBest').onclick = () => exclusive(async () => {
    if (state.job) throw Error('已有写入计划');
    let accepted = 0, tied = 0;
    for (const r of state.rows) {
      if (r.selected || ['skipped', 'suggested'].includes(r.searchState) ||
          r.decisionReasons?.length || r.parseIssue || !r.candidates?.length) continue;
      const [best, next] = r.candidates;
      if (best.score >= 95 && (!next || best.score - next.score >= 10)) {
        r.selected = best.id;
        r.searchState = 'manual';
        accepted++;
      } else if (best.score >= 95 && next && best.score - next.score < 10) {
        tied++;
      }
    }
    await persist();
    status(
      accepted
        ? `已人工采纳 ${accepted} 条高分首位候选` + (tied ? `（另有 ${tied} 条存在同分多版本，请在右侧按评价人数点选）` : '')
        : tied
          ? `未自动采纳：${tied} 条存在多个 95+ 同分版本（CD/黑胶/数字版），请在右侧核对评价人数后点选`
          : '没有可自动采纳的高分首位候选，请在右侧档案面板手动确认'
    );
  });

  $('saveAliases').onclick = () => exclusive(async () => {
    const x = JSON.parse($('aliases').value || '{}');
    if (!x || Array.isArray(x) || typeof x !== 'object' || !Object.values(x).every(v => Array.isArray(v) && v.every(a => typeof a === 'string'))) {
      throw Error('别名必须为对象，值为字符串数组');
    }
    const changed = cacheKey({}, x) !== cacheKey({}, state.aliases);
    state.aliases = x;
    for (const r of state.rows) {
      if (changed) {
        delete r.searchCheckpoint;
        r.searchPaused = false;
      }
      if (r.candidates.length && !['manual', 'skipped'].includes(r.searchState)) {
        const updated = r.reusedHint
            ? {...match({...r, url: r.candidates[0].url}, r.candidates, x), selected: null, searchState: 'review', recommendation: r.candidates[0].source === 'historical-approved' ? '历史快照未刷新；需人工确认，写前核对' : '历史链接需人工确认'}
            : match(r, r.candidates, x);
        if (changed && updated.searchState === 'preselected') {
          Object.assign(updated, {selected: null, searchState: 'review', recommendation: '别名已变更，请重新搜索以检查竞争条目'});
        }
        Object.assign(r, updated);
      }
    }
    await persist();
    status('别名已保存并重新评分');
  });

  $('search').onclick = () => exclusive(searchPendingRows);

  $('retrySearch').onclick = async () => {
    if (!editable()) return;
    let count = 0;
    for (const r of state.rows) {
      if (['failed', 'no-result'].includes(r.searchState) && !r.selected) {
        r.searchState = 'pending';
        r.error = '';
        if (r.candidates.length) delete state.cache[cacheKey(r, state.aliases)];
        count++;
      }
    }
    await persist();
    render();
    status(
      count
        ? `已将 ${count} 条失败或无结果项重新标为待搜索（有效空结果缓存仍保留 1 小时）`
        : '当前没有可重试的失败或未找到候选条目'
    );
  };

  $('cache').onclick = async () => {
    if (!editable()) return;
    if (!await askConfirm('清除搜索缓存及历史确认链接？不影响现有写入计划。', { title: '清除本地缓存', danger: true, confirmText: '清除缓存' })) return;
    state.cache = {};
    state.remembered = {};
    await persist();
    status('搜索缓存和历史链接已清除');
  };

  $('detectAccount').onclick = () => exclusive(async () => {
    const who = await live.resolveOwner(live.ownerLabel);
    live.owner = who.owner;
    if (who.label) live.ownerLabel = who.label;
    $('silentAccount').value = who.owner;
    syncDetectedOwner();
    status(`已识别当前登录豆瓣账户：${who.owner}${who.label ? '（' + who.label + '）' : ''}`, 'ready');
  });

  $('diagnose').onclick = () => exclusive(async () => {
    const target = state.job?.target || listId($('target').value.trim());
    if (!target) throw Error('请输入正确豆列 URL / ID');
    const s = (state.job?.policy || $('policy').value) === 'ranked' ? await orderedSnapshot(live, target) : await live.snapshot(target);
    if (s.owner && !$('silentAccount').value.trim()) $('silentAccount').value = s.owner;
    syncDetectedOwner();
    status(`只读诊断：${s.title} / ${s.total} 条 / ${s.complete ? '结构可识别' : '无法证明列表完整'} / 账户 ${s.owner || '未知'}`, 'ready');
  });

  $('policy').onchange = () => render();
  $('plan').onclick = () => exclusive(async () => { await createPlan({promptConfirm: true, autoRefreshDetail: false}); });
  $('run').onclick = () => exclusive(async () => { await executeJob({promptConfirm: true}); });

  $('autoRun').onclick = () => exclusive(async () => {
    if (!state.job) {
      const raw = $('text').value;
      if (!state.rows.length && raw.trim()) {
        parseCurrentInput();
        await persist();
        render();
      }
      const silentSnap = {
        owner: $('silentAccount').value,
        confirmed: $('silentConfirmed').checked === true,
        mode: $('silentMode').value,
        tested: $('silentTested').checked === true,
      };
      if (!silentSnap.owner.trim() && !live.owner) {
        const who = await live.resolveOwner(live.ownerLabel);
        live.owner = who.owner;
        if (who.label) live.ownerLabel = who.label;
        silentSnap.owner = who.owner;
      } else if (!silentSnap.owner.trim() && live.owner) {
        silentSnap.owner = live.owner;
      }
      if (!silentSnap.confirmed) {
        $('silentAccount').value = silentSnap.owner;
        syncDetectedOwner();
        throw Error('请先在「静默写入确认」勾选动态开关确认后再点写入');
      }
      if (silentSnap.mode === 'batch' && !silentSnap.tested) {
        $('silentAccount').value = silentSnap.owner;
        syncDetectedOwner();
        throw Error('批量写入前请先勾选试写确认，或保持默认的「单条试运行」');
      }
      const job = await createPlan({promptConfirm: false, autoRefreshDetail: true});
      if (!job) return;
      $('silentAccount').value = silentSnap.owner;
      $('silentConfirmed').checked = silentSnap.confirmed;
      $('silentMode').value = silentSnap.mode;
      $('silentTested').checked = silentSnap.tested;
      render();
    }
    await executeJob({promptConfirm: false});
  });

  $('verify').onclick = () => exclusive(async () => {
    const j = state.job;
    if (j.policy === 'ranked') {
      j.audit = null;
      await persist();
      const s = await orderedSnapshot(live, j.target);
      j.audit = strictAudit(j, s);
      if (j.planVersion === PLAN_VERSION && !j.repair && j.baseline !== null) {
        try { reconcile(j, s); } catch (e) { j.audit.reconcileError = e.message; }
      }
      await persist();
      const noteMsg = j.audit.noteStatus === 'verified'
        ? '顺序与备注已核验一致'
        : j.audit.noteStatus === 'mismatch'
          ? '顺序一致，但存在备注不符'
          : '添加时间序列一致；备注未核验';
      status(
        j.audit.orderOK && !j.audit.reconcileError ? noteMsg : '顺序或成员不一致，查看修复面板',
        j.audit.orderOK && !j.audit.reconcileError ? (j.audit.noteStatus === 'mismatch' ? 'warn' : 'ready') : 'error'
      );
      return;
    }
    const s = await live.snapshot(j.target);
    if (j.owner && j.owner !== s.owner) throw Error('账户与计划不一致');
    j.owner = s.owner;
    await persist();
    await verifyQueue(j, {contains: async (_target, id) => (s.ids.includes(id) ? 'present' : s.complete ? 'absent' : 'unknown')}, async () => { await persist(); render(); }, {paused: () => paused});
    status('核验结束，查看各项状态', 'ready');
  });

  $('pause').onclick = () => {
    paused = true;
    status('将在当前安全检查点暂停；不会强制取消已发送的提交', 'warn');
  };

  $('reveal').onclick = async () => {
    try {
      const musicOnly = activeStage !== 'execute';
      const target = !musicOnly && (state.job?.target || listId($('target').value.trim()));
      const activeRow = state.rows?.find(r => r.key === activeRowKey) || state.rows?.find(r => r.searchPaused) || state.rows?.[0];
      const activeCand = activeRow?.candidates?.find(c => c.id === activeRow.selected) || activeRow?.candidates?.[0];
      const activeUrl = activeCand?.url && subjectId(activeCand.url) ? activeCand.url : null;
      let fallbackUrl;
      if (musicOnly) {
        const query = activeRow && [activeRow.artist, activeRow.title].filter(Boolean).join(' ');
        const requestedUrl = subjectId(activeRow?.url) ? activeRow.url : null;
        fallbackUrl = activeUrl || requestedUrl || (query ? musicSearchUrl(query) : 'https://music.douban.com/');
      } else {
        const owner = accountId($('silentAccount')?.value || live.owner || state.job?.owner || '');
        fallbackUrl = target ? listUrl(target) : owner ? `https://www.douban.com/people/${owner}/` : 'https://www.douban.com/mine/';
      }
      const res = await live.reveal(fallbackUrl, {musicOnly});
      if (!busy && !cooldownTimer) {
        status(
          res?.opened === 'existing-tab'
            ? '已切换至当前自动化豆瓣标签页'
            : target
              ? `尚未启动自动化标签页，已打开目标豆列 ${target}`
              : musicOnly ? '已打开豆瓣音乐页面' : '已打开执行用豆瓣页面',
          'ready'
        );
      }
    } catch (e) {
      status('打开豆瓣页失败：' + (e.message || e), 'error');
    }
  };

  $('reset').onclick = () => exclusive(async () => {
    if (!await askConfirm('清除本地工作区、任务和缓存？不会删除豆瓣上的条目。若有不确定项，请先人工核实；请先导出报告。', { title: '重置整个工作区', danger: true, confirmText: '确认重置' })) return;
    state = await replaceWorkspace(state, blank());
    activeRowKey = null;
    rowNodeCache.clear();
    lastRenderedInspectorSig = '';
    syncInputs();
    openSettingsDrawer(false);
    setStage('import');
    status('已清除活动工作区；任务审计档案保留', 'ready');
  });

  $('resetKeepCache').onclick = () => exclusive(async () => {
    if (!await askConfirm('清除本地工作区及任务，但保留仍有效的本机搜索缓存和历史确认链接？请先导出报告。不会修改豆瓣。', { title: '清除当前任务', danger: true, confirmText: '确认清除' })) return;
    const old = state, next = blank();
    next.remembered = old.remembered || {};
    next.cache = Object.fromEntries(Object.entries(old.cache || {}).filter(([, v]) => v.version === MATCHER_VERSION && Date.now() >= v.at && Date.now() - v.at < (v.empty ? 3600000 : 86400000)));
    state = await replaceWorkspace(old, next);
    activeRowKey = null;
    rowNodeCache.clear();
    lastRenderedInspectorSig = '';
    syncInputs();
    openSettingsDrawer(false);
    setStage('import');
    status('工作区已清除；保留有效本机缓存与历史链接，访问预算未重置', 'ready');
  });

  $('importKnowledge').disabled = isLocked();
  $('importKnowledge').onchange = () => {
    if (!editable()) return;
    const f = $('importKnowledge').files[0];
    $('importKnowledge').value = '';
    if (!f) return;
    return exclusive(async () => {
      if (f.size > 32 * 1024 * 1024) throw Error('备份超过 32 MiB；请拆分知识库');
      const merged = mergeKnowledge(state.remembered, JSON.parse(await f.text()));
      if (!await askConfirm(`导入历史链接：新增 ${merged.added}，冲突 ${merged.conflicts}，忽略 ${merged.ignored}。只合并本地链接，不恢复任务或访问预算。继续？`, { title: '合并历史链接' })) return;
      state.remembered = merged.remembered;
      await persist();
      status('知识库已合并；导入的链接须重新核对详情', 'ready');
    });
  };

  $('exportLocal').onclick = async () => {
    try {
      const backup = await exportLocal();
      download('doulist-local-backup.json', JSON.stringify(backup, null, 2), 'application/json');
      status('已导出已提交的本地数据库、历史映射和审计档案；不包含访问预算');
    } catch (e) {
      status('数据库导出失败：' + e.message, 'error');
    }
  };

  $('export').onclick = () => download(
    'doulist-report.json',
    JSON.stringify({
      ...state,
      rows: state.rows.map(({searchCheckpoint, ...row}) => ({
        ...row,
        searchTrace: searchCheckpoint?.cursor?.trace || row.searchTrace || [],
      })),
      cache: undefined,
      remembered: undefined,
      liveSessionMetrics: {...live.metrics, traffic: live.traffic.metrics, lastDiagnostic: live.lastDiagnostic},
    }, null, 2),
    'application/json'
  );

  $('exportCsv').onclick = () => {
    const quote = csvSpreadsheetCell;
    const rows = [
      ['rank', 'artist', 'title', 'year', 'edition', 'note', 'url', 'match_state', 'write_state'],
      ...state.rows.map(r => [
        r.rank, r.artist, r.title, r.year, r.edition, r.note,
        r.candidates.find(c => c.id === r.selected)?.url,
        r.searchState,
        state.job?.items.find(i => i.rows.includes(r.key))?.state,
      ]),
    ];
    download('doulist-report.csv', '\uFEFF' + rows.map(r => r.map(quote).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
  };
}

function download(name, text, type) {
  const u = URL.createObjectURL(new Blob([text], {type}));
  const a = el('a');
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 1000);
}

globalThis.addEventListener?.('unhandledrejection', event => {
  if (event.reason?.storageStop) {
    storageBroken = true;
    status('存储故障，请重新打开：' + event.reason.message, 'error');
    if (state) render();
    event.preventDefault();
  }
});

initialize();

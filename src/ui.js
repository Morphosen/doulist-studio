// Pure UI helpers, organic chisel-brush ink marks, and read-only evidence projections.
import {exactNorm, subjectUrl, listUrl} from './core.js';
import {ratingEvidence} from './versions.js';

export const STATUS_LABELS = {
  pending: '待处理',
  preselected: '高可信预选',
  suggested: '建议采纳',
  review: '待人工确认',
  'no-result': '未找到候选',
  failed: '失败',
  manual: '已人工选择',
  skipped: '已跳过',
  sending: '写入中断风险',
  submitted: '已提交·待核验',
  uncertain: '不确定·已停止',
  verified: '成员已核验',
  existing: '此前已存在',
};

export const HISTORY_LABELS = {
  baseline: '建立空豆列基线',
  intent: '持久化写入意图',
  'intent-withdrawn': '发送前撤回意图',
  observed: '独立观察到成员',
  'retry-authorized': '人工核实授权重试',
  'settled-for-repair': '人工结清供修复',
  'repair-preview': '生成修复预览',
  'repair-applied': '完成手动修复',
};

// 4 deterministic organic chisel-tip highlighter paths (viewBox 0 0 120 24, non-uniform scaling).
const BRUSH_PROFILES = [
  {
    main: 'M 4,4.2 Q 60,2.2 115,3.5 Q 118.5,11.5 114,20.5 Q 60,22.2 3.5,20.2 Q 1.2,12 4,4.2 Z',
    tail: 'M 114.5,4.8 Q 119.5,12 115.2,19.4 L 112.8,19.4 Q 116.8,12 113.2,4.8 Z',
  },
  {
    main: 'M 6.5,3.2 Q 60,4.5 116.5,3.2 Q 119.2,9 115,20.8 Q 60,19.8 2.5,20.6 Q 0.8,15 3.6,8.5 Q 4.8,4 6.5,3.2 Z',
    tail: 'M 115.5,4.2 Q 119.8,10.5 116,19.5 L 113.8,19.5 Q 117.2,11.2 114,4.2 Z',
  },
  {
    main: 'M 3.5,4.6 Q 42,2.4 82,4.4 Q 115.5,3.2 117.5,8.5 Q 118,16 113.5,20.6 Q 78,19.4 38,21.6 Q 3,20.2 1.8,15.5 Q 1.2,7.5 3.5,4.6 Z',
    tail: '',
  },
  {
    main: 'M 5,3.6 Q 60,3.0 116,3.8 Q 118.8,12 112.5,20.8 Q 60,21.4 3.2,20.4 Q 1.4,12.5 5,3.6 Z',
    tail: 'M 115,5 Q 119.2,12 113.8,19.5 L 111.8,19.5 Q 116.5,12 113.5,5 Z',
  },
];

function hashSeed(s) {
  let h = 0;
  const str = String(s || '');
  for (let i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined && text !== null) e.textContent = String(text);
  if (cls) e.className = cls;
  return e;
}

export function btn(text, fn, cls) {
  const b = el('button', text, cls);
  b.type = 'button';
  b.addEventListener('click', fn);
  return b;
}

export function link(url, text, cls) {
  const a = el('a', text, cls);
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}

/**
 * Renders a simulated organic chisel-brush evidence stamp (松绿 / 赭琥珀 / 钴蓝 / 朱红 / 丁香).
 * Falls back cleanly to a plain <span> inside minimal Node DOM harnesses.
 */
export function evidenceBadge(text, tone = 'neutral', extraCls = '', seedKey = '') {
  const cls = ['brush-mark', 'tone-' + tone, extraCls].filter(Boolean).join(' ');
  const wrap = el('span', undefined, cls);

  if (tone !== 'neutral' && typeof document.createElementNS === 'function') {
    const NS = 'http://www.w3.org/2000/svg';
    const profile = BRUSH_PROFILES[hashSeed(seedKey || text) % BRUSH_PROFILES.length];
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'brush-svg');
    svg.setAttribute('viewBox', '0 0 120 24');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');

    const path = document.createElementNS(NS, 'path');
    path.setAttribute('class', 'brush-path');
    path.setAttribute('d', profile.main);
    path.setAttribute('filter', 'url(#ink-soak)');
    svg.appendChild(path);

    if (profile.tail) {
      const tail = document.createElementNS(NS, 'path');
      tail.setAttribute('class', 'brush-tail');
      tail.setAttribute('d', profile.tail);
      svg.appendChild(tail);
    }
    wrap.append(svg);
  }

  wrap.append(el('span', text, 'brush-label'));
  return wrap;
}

export function rowBadgeSpec(r) {
  if (r.parseIssue) return {text: '需修正', tone: 'danger'};
  if (r.searchState === 'failed') return {text: '搜索失败', tone: 'danger'};
  if (r.searchState === 'no-result') return {text: '未找到', tone: 'danger'};
  if (r.searchState === 'skipped') return {text: '已跳过', tone: 'neutral'};
  if (r.searchPaused) return {text: '搜索已暂停', tone: 'review'};
  if (r.searchState === 'suggested') return {text: '建议采纳', tone: 'review'};
  const sel = r.selected ? r.candidates?.find(c => c.id === r.selected) : null;
  if (sel) {
    if (sel.source === 'historical-approved') return {text: '历史快照·待写前核对', tone: 'history'};
    if (r.searchState === 'preselected') return {text: '高可信预选', tone: 'verified'};
    return {text: '已人工确认', tone: 'verified'};
  }
  if (r.searchState === 'review') return {text: '待人工确认', tone: 'review'};
  return {text: '待搜索', tone: 'neutral'};
}

export function queueBadgeSpec(item) {
  switch (item.state) {
    case 'verified': return {text: '成员已核验', tone: 'verified'};
    case 'existing': return {text: '此前已存在', tone: 'verified'};
    case 'submitted': return {text: '已提交·待核验', tone: 'info'};
    case 'sending': return {text: '写入中断风险', tone: 'danger'};
    case 'uncertain': return {text: '不确定·已停止', tone: 'danger'};
    case 'failed': return {text: '失败', tone: 'danger'};
    default: return {text: '等待执行', tone: 'neutral'};
  }
}

export function formatCount(n, unit = '') {
  if (!Number.isSafeInteger(n)) return '未知';
  return n.toLocaleString('en-US') + unit;
}

export function formatRating(c, unit = '') {
  const evidence = ratingEvidence(c);
  return evidence.state === 'low-or-none' ? '暂无足够评分' : formatCount(evidence.count, unit);
}

export function sourceLabel(c) {
  if (c.source === 'search-card') return '搜索卡片 · 待核对详情';
  if (c.source === 'version-summary') return '版本摘要';
  if (c.source === 'historical-approved') {
    const dt = c.historyAt ? new Date(c.historyAt).toLocaleDateString() : '未知';
    return `历史快照 · ${dt}`;
  }
  if (c.source === 'public-fixture') return '离线样本';
  return '真实详情';
}

export function filterRows(rows, filter) {
  if (filter === 'review') return rows.filter(r => !r.selected && r.searchState !== 'skipped');
  if (filter === 'ready') return rows.filter(r => !!r.selected);
  if (filter === 'unmatched') return rows.filter(r => !!r.parseIssue || ['failed', 'no-result'].includes(r.searchState));
  return rows;
}

export function rowFingerprint(r, inspected, locked) {
  const sel = r.selected ? r.candidates?.find(c => c.id === r.selected) : null;
  return JSON.stringify([
    r.key, r.rank, r.artist, r.title, r.year, r.edition, r.parseIssue, r.searchState,
    r.selected, r.suggestedId, r.searchPaused, r.candidates?.length || 0, r.error || '',
    sel ? [sel.id, sel.title, sel.artist, sel.year, sel.edition, sel.source] : null,
    inspected, locked,
  ]);
}

export function computeDimChecks(row, candidate) {
  if (!candidate) {
    return [
      {label: '标题', state: 'miss', text: '—'},
      {label: '艺人', state: 'miss', text: '—'},
      {label: '年份', state: 'miss', text: '—'},
      {label: '版本', state: 'miss', text: '—'},
    ];
  }
  const reasons = candidate.reasons || [];
  const titleOk = !reasons.includes('标题非精确');
  const artistOk = !reasons.includes('艺术家非精确');
  const yearOk = !reasons.includes('年份不同') && !reasons.includes('候选年份未知') && !!candidate.year;
  const yearWarn = reasons.includes('年份不同') || reasons.includes('候选年份未知') || !row.year;
  const edOk = !reasons.includes('版本标记不一致') && !reasons.includes('候选版本信息缺失') && !reasons.includes('简介或曲目提示可能存在不同版本') && !!candidate.edition;
  return [
    {label: '标题', state: titleOk ? 'ok' : 'warn', text: titleOk ? '精确' : '偏差'},
    {label: '艺人', state: artistOk ? 'ok' : 'warn', text: artistOk ? '精确' : '偏差'},
    {label: '年份', state: !yearWarn && yearOk ? 'ok' : candidate.year ? 'warn' : 'miss', text: candidate.year || '未知'},
    {label: '版本', state: edOk ? 'ok' : 'warn', text: edOk ? '清晰' : '复核'},
  ];
}

export function buildCandidatePlate(r, c, {locked, radioName, onSelect}) {
  const selected = r.selected === c.id;
  const suggested = r.searchState === 'suggested' && r.suggestedId === c.id;
  const canSelect = !locked && c.source !== 'search-card';
  const card = el('div', undefined, 'candidate' + (selected ? ' selected' : '') +
    (suggested ? ' is-suggested' : '') + (canSelect ? '' : ' is-locked'));
  const radio = el('input');
  radio.type = 'radio';
  radio.name = radioName;
  radio.checked = selected;
  radio.disabled = !canSelect;
  radio.setAttribute('aria-label', `选择 ${c.title} (${c.year || '年份未知'})`);
  radio.addEventListener('change', () => { if (canSelect) onSelect(c); });

  const body = el('div', undefined, 'candidate-body');
  const top = el('div', undefined, 'candidate-top');
  top.append(
    el('span', c.title, 'candidate-title'),
    el('span', `${c.score ?? '—'} PTS`, 'score-chip')
  );

  const plate = el('div', undefined, 'candidate-plate');
  const addKv = (k, v, diff = false) => {
    const kv = el('div', undefined, 'plate-kv');
    kv.append(el('span', k, 'plate-k'), el('span', v, 'plate-v' + (diff ? ' is-diff' : '')));
    plate.append(kv);
  };
  const artistDiff = !!r.artist && !!c.artist && exactNorm(r.artist) !== exactNorm(c.artist);
  const yearDiff = !!r.year && !!c.year && r.year !== c.year;
  addKv('艺人', c.artist || '未知', artistDiff);
  addKv('年份', c.year || '未知', yearDiff);
  addKv('版本', c.edition || '未知');
  addKv('评价', formatRating(c, ' 人'));
  addKv('听过', formatCount(c.listenedCount, ' 人'));
  addKv('来源', sourceLabel(c));

  const reasonsWrap = el('div', undefined, 'candidate-reasons');
  if (selected) reasonsWrap.append(evidenceBadge('当前已选', 'verified', '', `sel-${c.id}`));
  if (suggested) reasonsWrap.append(evidenceBadge('建议采纳', 'review', '', `suggested-${c.id}`));
  if (c.source === 'historical-approved') {
    reasonsWrap.append(evidenceBadge('未刷新快照', 'history', '', `hist-${c.id}`));
  }
  if (c.reasons?.length) {
    for (const reason of c.reasons) {
      reasonsWrap.append(evidenceBadge(reason, 'review', '', `${c.id}-${reason}`));
    }
  } else {
    reasonsWrap.append(evidenceBadge('字段精确一致', 'verified', '', `exact-${c.id}`));
  }

  const links = el('div', undefined, 'candidate-links');
  links.append(link(c.url, '查看豆瓣原条目 ↗'));
  if (c.versionGroup) links.append(link(c.versionGroup, '全部版本 ↗'));

  body.append(top, plate, reasonsWrap, links);
  body.addEventListener('click', e => {
    if (e.target?.tagName !== 'A' && !radio.disabled) {
      radio.checked = true;
      onSelect(c);
    }
  });

  card.append(radio, body);
  return card;
}

export function buildRowElement(r, {inspected, locked, onInspect, onSelectCandidate}) {
  const row = el('div', undefined, 'row' + (inspected ? ' is-inspected' : ''));
  row.setAttribute('data-row-key', r.key);
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', inspected ? 'true' : 'false');

  const rankNum = String(r.rank || '').padStart(2, '0');
  row.append(el('div', rankNum, 'row-rank'));

  const body = el('div', undefined, 'row-body');
  const titleLine = el('div', undefined, 'row-title-line');
  titleLine.append(
    el('span', r.title || '(缺少专辑名)', 'row-album'),
    el('span', r.artist ? `— ${r.artist}` : '', 'row-artist')
  );
  if (r.year) titleLine.append(el('span', r.year, 'row-year'));
  body.append(titleLine);

  const evLine = el('div', undefined, 'row-evidence-line');
  const sel = r.selected ? r.candidates?.find(c => c.id === r.selected) : null;
  if (r.parseIssue) {
    evLine.append(el('span', r.parseIssue));
  } else if (sel) {
    const summary = [sel.title, sel.year || '年份未知', sel.edition || '版本未知'].filter(Boolean).join(' · ');
    evLine.append(el('span', summary), link(sel.url, '打开已选豆瓣条目', 'row-selected-link'));
  } else if (r.error) {
    evLine.append(el('span', r.error));
  } else if (r.candidates?.length) {
    evLine.append(el('span', `${r.candidates.length} 个候选待人工核对`));
  } else {
    evLine.append(el('span', r.searchState === 'skipped' ? '已标记跳过' : '尚未搜索候选'));
  }
  body.append(evLine);
  row.append(body);

  const side = el('div', undefined, 'row-side');
  const badge = rowBadgeSpec(r);
  side.append(evidenceBadge(badge.text, badge.tone, '', `${r.key}-${badge.text}`));
  if (r.candidates?.length) side.append(el('span', `${r.candidates.length} 候选`, 'row-cand-count'));
  row.append(side);

  // Narrow-viewport inline fallback + DOM contract compatibility
  const details = el('details', undefined, 'row-inline-details');
  details.append(el('summary', `候选版本 (${r.candidates?.length || 0}) · 展开核对`));
  let built = false;
  const populate = () => {
    if (built) return;
    built = true;
    const list = el('div', undefined, 'candidate-list');
    for (const c of r.candidates || []) {
      list.append(buildCandidatePlate(r, c, {locked, radioName: `inline-${r.key}`, onSelect: onSelectCandidate}));
    }
    if (!r.candidates?.length) list.append(el('p', '暂无候选，可点击搜索或粘贴 URL。', 'micro-note'));
    details.append(list);
  };
  details.addEventListener('toggle', () => { if (details.open) populate(); });
  row.append(details);

  row.addEventListener('click', e => {
    const tag = e.target?.tagName;
    if (tag === 'A' || tag === 'SUMMARY' || tag === 'INPUT' || tag === 'BUTTON') return;
    onInspect(r.key);
  });

  return row;
}

export function renderAuditLedgerView(root, job) {
  root.replaceChildren();
  const head = el('div', undefined, 'ledger-head');
  head.append(el('h3', '独立核验簿'), el('small', 'VERIFICATION LEDGER'));
  root.append(head);

  if (!job) {
    root.append(el('p', '建立写入计划后，此处按「顺序 / 成员 / 备注」三项独立记账，仅呈现真实观察与历史事件。', 'micro-note'));
    return;
  }

  const total = job.items.length;
  const verified = job.items.filter(i => ['verified', 'existing'].includes(i.state)).length;
  const uncertain = job.items.filter(i => ['sending', 'submitted', 'uncertain'].includes(i.state)).length;
  const audit = job.audit;

  const trio = el('div', undefined, 'evidence-trio');
  const addCell = (kicker, label, tone, seed) => {
    const c = el('div');
    c.append(el('span', kicker, 'ev-cell-k'), evidenceBadge(label, tone, '', seed));
    trio.append(c);
  };

  if (job.policy === 'ranked') {
    if (!audit) addCell('ORDER · 顺序', '尚未核验', 'neutral', 'ord-none');
    else if (audit.orderOK && !audit.reconcileError) addCell('ORDER · 顺序', '序列一致', 'verified', 'ord-ok');
    else addCell('ORDER · 顺序', '顺序异常', 'danger', 'ord-bad');
  } else {
    addCell('ORDER · 顺序', '收藏不保序', 'neutral', 'ord-col');
  }

  addCell(
    'MEMBERS · 成员',
    `${verified}/${total}` + (uncertain ? ` · 未决 ${uncertain}` : ''),
    uncertain ? 'danger' : verified === total && total > 0 ? 'verified' : 'info',
    `mem-${verified}-${total}`
  );

  if (audit) {
    if (audit.noteStatus === 'verified') addCell('NOTES · 备注', '备注一致', 'verified', 'note-ok');
    else if (audit.noteStatus === 'mismatch') addCell('NOTES · 备注', `不一致 ${audit.noteMismatch?.length ?? '?'}`, 'danger', 'note-bad');
    else addCell('NOTES · 备注', `未核验 ${audit.noteUnknown?.length ?? total}`, 'review', 'note-unk');
  } else {
    addCell('NOTES · 备注', '未核验', 'review', 'note-wait');
  }
  root.append(trio);

  if (audit) {
    const detail = [
      `缺失 ${audit.missing?.length ?? '未知'}`,
      `额外 ${audit.extra?.length ?? '未知'}`,
      audit.observedAt ? `快照 ${new Date(audit.observedAt).toLocaleTimeString([], {hour12: false})}` : null,
      audit.reconcileError || null,
    ].filter(Boolean).join(' · ');
    root.append(el('p', detail, 'micro-note'));
  }

  if (job.mode === 'live' && job.policy === 'ranked') {
    const linkBar = el('div', undefined, 'dossier-actions');
    linkBar.append(link(listUrl(job.target) + '?sort=time&sub_type=', '打开豆瓣添加时间视图 ↗', 'quiet-link'));
    root.append(linkBar);
  }

  if (Array.isArray(job.history) && job.history.length) {
    const details = el('details', undefined, 'hairline-disclosure');
    details.open = true;
    details.append(el('summary', `真实事件记录 (${job.history.length} 条)`));
    const list = el('div', undefined, 'history-scroll');
    for (const h of [...job.history].reverse().slice(0, 50)) {
      const row = el('div', undefined, 'history-row');
      const time = h.at ? new Date(h.at).toLocaleTimeString([], {hour12: false}) : '--:--:--';
      row.append(
        el('span', time, 'mono'),
        el('span', HISTORY_LABELS[h.event] || h.event),
        h.id ? link(subjectUrl(h.id), h.rank ? `#${h.rank}` : h.id, 'mono') : el('span', '—', 'mono')
      );
      list.append(row);
    }
    details.append(list);
    root.append(details);
  }
}

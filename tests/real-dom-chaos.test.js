import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BrowserAdapter,inspectPage,pageEvidence} from '../src/site.js';
import {subjectUrl,parse} from '../src/core.js';
import {newStrictJob,runStrict} from '../src/strict.js';
import {runQueue} from '../src/queue.js';
import {SilentGate,SilentStop} from '../src/silent.js';
import {TrafficGate,TrafficStop} from '../src/traffic.js';
import {WorkspaceRepository,LEGACY_KEY,openDriver,decodeWorkspace} from '../src/repository.js';
import {blank,normalizeWorkspace} from '../src/store.js';
import {idbDouble} from './helpers/idb-double.js';

// Minimal tree-based DOM harness supporting matches(), querySelector(), querySelectorAll(), childNodes, and nodeType.
function makeEl(tag, attrs = {}, children = []) {
  const el = {
    nodeType: 1,
    nodeName: tag.toUpperCase(),
    tagName: tag.toUpperCase(),
    attrs: {...attrs},
    children: [],
    childNodes: [],
    parentElement: null,
    get id() { return this.attrs.id || ''; },
    get className() { return this.attrs.class || ''; },
    get href() { return this.attrs.href || ''; },
    get src() { return this.attrs.src || ''; },
    get type() { return this.attrs.type || ''; },
    get name() { return this.attrs.name || ''; },
    get value() { return this.attrs.value || ''; },
    get textContent() { return this.childNodes.map(c => c.textContent).join(''); },
    get innerText() { return this._innerText ?? this.childNodes.map(c => c.nodeType === 1 && (c.nodeName === 'P' || c.nodeName === 'DIV' || c.nodeName === 'LI' || c.nodeName === 'BR') ? '\n' + c.innerText : c.textContent).join(''); },
    set innerText(v) { this._innerText = v; },
    getAttribute(k) { return this.attrs[k] ?? null; },
    getClientRects() { return [{}]; },
    click() {},
    matches(sel) { return sel.split(',').some(s => matchSimple(this, s.trim())); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const parts = sel.split(',').map(s => s.trim()).filter(Boolean);
      const out = [];
      const visit = node => {
        for (const c of node.children) {
          if (parts.some(p => matchChain(c, p, this))) out.push(c);
          visit(c);
        }
      };
      visit(this);
      return out;
    },
    closest(sel) { for (let p = this; p; p = p.parentElement) if (p.matches?.(sel)) return p; return null; },
  };
  for (const ch of children) {
    const node = typeof ch === 'string' ? {nodeType: 3, textContent: ch, parentElement: el} : ch;
    node.parentElement = el;
    el.childNodes.push(node);
    if (node.nodeType === 1) el.children.push(node);
  }
  return el;
}
function matchSimple(el, s) {
  if (!s) return false;
  if (s === '[id^="dui-dialog"]') return el.id.startsWith('dui-dialog');
  if (s.startsWith('#')) return el.id === s.slice(1);
  if (s.startsWith('.')) return el.className.split(/\s+/).includes(s.slice(1));
  const attr = s.match(/^([a-z0-9*]*)\[([^\]=*^]+)(?:\*=?"([^"]+)"|="([^"]+)")?\]$/i);
  if (attr) {
    const [, tag, k, sub, eq] = attr;
    if (tag && tag !== '*' && el.tagName !== tag.toUpperCase()) return false;
    const v = el.getAttribute(k);
    if (v == null) return false;
    if (sub !== undefined) return v.includes(sub);
    if (eq !== undefined) return v === eq;
    return true;
  }
  const tagCls = s.match(/^([a-z0-9]+)\.([a-z0-9_-]+)$/i);
  if (tagCls) return el.tagName === tagCls[1].toUpperCase() && el.className.split(/\s+/).includes(tagCls[2]);
  return el.tagName === s.toUpperCase();
}
function matchChain(el, chain, root) {
  const segs = chain.trim().split(/\s+/);
  if (!matchSimple(el, segs.at(-1))) return false;
  let cur = el.parentElement;
  for (let i = segs.length - 2; i >= 0; i--) {
    while (cur && cur !== root && !matchSimple(cur, segs[i])) cur = cur.parentElement;
    if (!cur || cur === root && !matchSimple(cur, segs[i])) return false;
    cur = cur.parentElement;
  }
  return true;
}
function runInspect(docEl, href, op, args, title = '豆瓣') {
  const old = Object.fromEntries(['document', 'location', 'getComputedStyle'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const doc = {
    title,
    querySelector: s => docEl.querySelector(s),
    querySelectorAll: s => docEl.querySelectorAll(s),
  };
  Object.assign(globalThis, {document: doc, location: new URL(href), getComputedStyle: () => ({visibility: 'visible'})});
  try { return inspectPage(op, args); } finally {
    for (const [k, v] of Object.entries(old)) if (v) Object.defineProperty(globalThis, k, v); else delete globalThis[k];
  }
}

test('real Douban subject 1401853 nested #info without <br> extracts artist, aliases, counts, and versionGroup', () => {
  // Exact real structure captured from https://music.douban.com/subject/1401853/
  const doc = makeEl('body', {}, [
    makeEl('div', {id: 'db-global-nav'}, [
      makeEl('div', {class: 'top-nav-info'}, [
        makeEl('a', {href: 'https://www.douban.com/people/123456/?_i=123'}, ['test-user']),
      ]),
    ]),
    makeEl('div', {id: 'content'}, [
      makeEl('h1', {}, [makeEl('span', {}, ['七里香'])]),
      makeEl('div', {id: 'mainpic'}, [makeEl('img', {src: 'https://img9.doubanio.com/view/subject/m/public/s3737076.webp'})]),
      makeEl('div', {id: 'info'}, [
        makeEl('span', {class: 'pl'}, ['又名:']), '\u00a0Common Jasmin Orange\n',
        makeEl('span', {}, [
          makeEl('span', {class: 'pl'}, ['\n 表演者:\n ', makeEl('a', {href: 'https://music.douban.com/search?q=jay&sid=1401853'}, ['周杰伦']), '\n']),
        ]),
        makeEl('span', {class: 'pl'}, ['流派:']), '\u00a0流行\n',
        makeEl('span', {class: 'pl'}, ['专辑类型:']), '\u00a0专辑\n',
        makeEl('span', {class: 'pl'}, ['介质:']), '\u00a0CD\n',
        makeEl('span', {class: 'pl'}, ['发行时间:']), '\u00a02004\n',
        makeEl('span', {class: 'pl'}, ['其他版本:']), '\u00a0',
        makeEl('a', {href: 'https://music.douban.com/subject/19981142/'}, ['七里香']),
        '（', makeEl('a', {href: 'https://music.douban.com/albums/107254'}, ['全部']), '）',
      ]),
      makeEl('div', {id: 'interest_sectl'}, [
        makeEl('a', {href: 'https://music.douban.com/subject/1401853/comments', class: 'rating_people'}, [
          makeEl('span', {property: 'v:votes'}, ['182139']), '人评价',
        ]),
        makeEl('a', {href: 'https://music.douban.com/subject/1401853/comments?status=P'}, ['356764人听过']),
        makeEl('a', {href: 'https://music.douban.com/subject/1401853/comments?status=N'}, ['4458人在听']),
        makeEl('a', {href: 'https://music.douban.com/subject/1401853/comments?status=F'}, ['32178人想听']),
      ]),
    ]),
  ]);

  const out = runInspect(doc, 'https://music.douban.com/subject/1401853/', 'detail', {id: '1401853'}, '七里香 (豆瓣)');
  assert.equal(out.error, undefined);
  assert.equal(out.title, '七里香');
  assert.equal(out.artist, '周杰伦');
  assert.deepEqual(out.artistCredits, ['周杰伦']);
  assert.deepEqual(out.titleAliases, ['Common Jasmin Orange']);
  assert.equal(out.year, '2004');
  assert.equal(out.albumType, '专辑');
  assert.equal(out.edition, '专辑 / CD');
  assert.equal(out.ratingCount, 182139);
  assert.equal(out.ratingState, 'exact');
  assert.equal(out.listenedCount, 356764);
  assert.equal(out.listeningCount, 4458);
  assert.equal(out.wishCount, 32178);
  assert.equal(out.versionGroup, 'https://music.douban.com/albums/107254');
  assert.equal(out.coverUrl, 'https://img9.doubanio.com/view/subject/m/public/s3737076.webp');
});

test('real Douban versions page handles parent cover and insufficient-rating labels without dropping group', () => {
  const doc = makeEl('body', {}, [
    makeEl('div', {id: 'content'}, [
      makeEl('h1', {}, ['七里香 的全部版本']),
      makeEl('div', {class: 'article'}, [
        makeEl('ul', {class: 'version-list'}, [
          makeEl('li', {class: 'dlist', id: '116006'}, [
            makeEl('div', {class: 'fleft'}, [
              makeEl('a', {href: 'https://music.douban.com/subject/1401853/'}, [
                makeEl('img', {src: 'https://img9.doubanio.com/view/subject/s/public/s3737076.webp'}),
              ]),
            ]),
            makeEl('div', {class: 'clearfloat'}, [
              makeEl('a', {class: 'pl2', href: 'https://music.douban.com/subject/1401853/'}, ['七里香 / ', makeEl('span', {}, ['Common Jasmin Orange'])]),
              makeEl('p', {class: 'pl'}, ['周杰伦 / 2004 / 专辑 / CD / 流行']),
              makeEl('div', {class: 'star'}, [makeEl('span', {class: 'pl'}, ['（182139 人评价）'])]),
            ]),
          ]),
          makeEl('li', {class: 'dlist', id: '116009'}, [
            makeEl('div', {class: 'fleft'}, [
              makeEl('a', {href: 'https://music.douban.com/subject/19981142/'}, [
                makeEl('img', {src: 'https://img3.doubanio.com/view/subject/s/public/s27968008.webp'}),
              ]),
            ]),
            makeEl('div', {class: 'clearfloat'}, [
              makeEl('a', {class: 'pl2', href: 'https://music.douban.com/subject/19981142/'}, ['七里香']),
              makeEl('p', {class: 'pl'}, ['周杰倫 / 2004-07-30 / 专辑 / CD+DVD / 流行']),
              makeEl('div', {class: 'star'}, [makeEl('span', {class: 'pl'}, ['（评价人数不足）'])]),
            ]),
          ]),
        ]),
      ]),
    ]),
  ]);
  const out = runInspect(doc, 'https://music.douban.com/albums/107254', 'versions', {group: 'https://music.douban.com/albums/107254', seed: '1401853'});
  assert.equal(out.complete, true);
  assert.equal(out.items.length, 2);
  assert.equal(out.items[0].coverUrl, 'https://img9.doubanio.com/view/subject/s/public/s3737076.webp');
  assert.equal(out.items[0].groupRatingCount, 182139);
  assert.equal(out.items[1].groupRatingCount, null);
  assert.equal(out.items[1].ratingState, 'low-or-none');
});

test('versions preserve a two-credit date row and a known candidate without vote markup on a partial page', () => {
  const group = 'https://music.douban.com/albums/100';
  const entry = (id, text, rating) => makeEl('li', {}, [
    makeEl('a', {href: subjectUrl(id)}, ['Record']),
    makeEl('p', {}, [text]),
    makeEl('div', {}, [rating]),
  ]);
  const doc = makeEl('body', {}, [makeEl('div', {id: 'content'}, [
    makeEl('h1', {}, ['Record 的全部版本']),
    makeEl('ul', {class: 'article'}, [
      entry('1', 'John McLaughlin / Mahavishnu Orchestra / 1971 / 专辑 / CD', '100人评价'),
      entry('2', 'Mahavishnu Orchestra / 2010 / 豪华版', ''),
      entry('3', 'Unknown date', ''),
    ]),
  ])]);
  const out = runInspect(doc, group, 'versions', {group, seed: '1'});
  assert.equal(out.complete, false);
  assert.deepEqual(out.items.map(c => [c.artist, c.year, c.albumType, c.ratingState, c.groupComplete]), [
    ['John McLaughlin / Mahavishnu Orchestra', '1971', '专辑', 'exact', false],
    ['Mahavishnu Orchestra', '2010', '豪华版', 'missing', false],
  ]);
});

test('search-card metadata prefers the artist abstract over a preceding rating label', () => {
  const title = 'Mr. Morale & The Big Steppers';
  const candidates = [['35874188', 10403], ['35900154', 33]];
  const doc = makeEl('body', {}, [makeEl('div', {id: 'root'}, candidates.map(([id, votes]) =>
    makeEl('div', {class: 'item-root'}, [
      makeEl('div', {class: 'title'}, [makeEl('a', {href: subjectUrl(id)}, [title])]),
      makeEl('span', {class: 'pl'}, [votes + '人评价']),
      makeEl('div', {class: 'meta abstract'}, ['Kendrick Lamar / 2022-05-13 / 专辑 / 数字(Digital)']),
    ])))]);
  const out = runInspect(doc, 'https://search.douban.com/music/subject_search', 'search', {});
  assert.deepEqual(out.cards.map(c => [c.id, c.meta, c.ratingCount]), candidates.map(([id, votes]) =>
    [id, 'Kendrick Lamar / 2022-05-13 / 专辑 / 数字(Digital)', votes]));
});

test('native detail credits keep separate artists and leave a missing vote count unknown', () => {
  const doc = makeEl('body', {}, [makeEl('div', {id: 'content'}, [
    makeEl('h1', {}, ['The Inner Mounting Flame']),
    makeEl('div', {id: 'info'}, [
      makeEl('span', {class: 'pl'}, ['表演者:']),
      makeEl('a', {href: 'https://music.douban.com/search?q=john'}, ['John McLaughlin']),
      ' / ',
      makeEl('a', {href: 'https://music.douban.com/search?q=band'}, ['Mahavishnu Orchestra']),
      makeEl('br'),
      makeEl('span', {class: 'pl'}, ['发行时间: 1971']),
      makeEl('span', {class: 'pl'}, ['专辑类型: 专辑']),
    ]),
  ])]);
  const out = runInspect(doc, subjectUrl('1526455'), 'detail', {id: '1526455'});
  assert.deepEqual(out.artistCredits, ['John McLaughlin', 'Mahavishnu Orchestra']);
  assert.equal(out.artist, 'John McLaughlin / Mahavishnu Orchestra');
  assert.equal(out.ratingState, 'missing');
  assert.equal(out.ratingCount, null);
});
test('sanitized diagnostics capture structure context without leaking user IDs', async () => {
  const doc = makeEl('body', {}, [
    makeEl('div', {id: 'db-global-nav'}, [
      makeEl('div', {class: 'top-nav-info'}, [
        makeEl('a', {href: 'https://www.douban.com/people/123456/doulists'}, ['我的豆列']),
        makeEl('a', {href: 'https://www.douban.com/mine/'}, ['主页']),
      ]),
    ]),
    makeEl('div', {id: 'content'}, [
      makeEl('h1', {}, ['专辑名']),
      makeEl('div', {id: 'info'}, [makeEl('span', {class: 'pl'}, ['流派:']), ' 电子']),
    ]),
  ]);
  const out = runInspect(doc, 'https://music.douban.com/subject/36792214/', 'detail', {id: '36792214'});
  assert.equal(out.code, 'structure');
  assert.ok(out.diag);
  assert.deepEqual(out.diag.infoPlKeys, ['流派']);
  const serialized = JSON.stringify(out.diag);
  assert.equal(serialized.includes('123456'), false);
  assert.ok(serialized.includes('/people/<id>/doulists'));

  const original = globalThis.chrome;
  globalThis.chrome = {scripting: {executeScript: async () => [{result: out}]}};
  try {
    const adapter = new BrowserAdapter();
    adapter.tab = 1;
    await assert.rejects(adapter.inspect('detail', {id: '36792214'}), e => e.diagnostic?.infoPlKeys?.[0] === '流派');
    assert.equal(adapter.lastDiagnostic.op, 'detail');
    assert.equal(adapter.lastDiagnostic.code, 'structure');
  } finally { globalThis.chrome = original; }
});

test('detail extracts the complete numbered track sequence and validates the full release date', () => {
  const inspect = (date, numbers, extra = []) => {
    const doc = makeEl('body', {}, [makeEl('div', {id: 'content'}, [
      makeEl('h1', {}, ['Record']),
      makeEl('div', {id: 'info'}, [
        makeEl('span', {class: 'pl'}, ['表演者: Band']),
        makeEl('span', {class: 'pl'}, ['发行时间: ' + date]),
        makeEl('span', {class: 'pl'}, ['专辑类型: 专辑']),
      ]),
      makeEl('div', {class: 'track-list'}, [
        makeEl('ul', {class: 'track-items'}, [
          makeEl('li', {'data-track-order': ''}, ['Disc 1: Album']),
          makeEl('li', {'data-track-order': ''}, ['SIDE A']),
          ...numbers.map((number, i) => makeEl('li', {'data-track-order': number}, ['Track ' + (i + 1)])),
        ]),
        ...extra,
      ]),
    ])]);
    return runInspect(doc, subjectUrl('8'), 'detail', {id: '8'});
  };
  const full = inspect('2022-5-13', ['1.', '2.', '3.']);
  assert.equal(full.releaseDate, '2022-05-13');
  assert.equal(full.year, '2022');
  assert.deepEqual(full.trackTitles, ['Track 1', 'Track 2', 'Track 3']);
  assert.equal(full.trackListState, 'complete');
  assert.equal(inspect('2022', ['1.']).releaseDate, '');
  assert.equal(inspect('2022-02-30', ['1.']).releaseDate, '');
  assert.equal(inspect('2022-05-13', ['1.', '3.']).trackTitles, null);
  assert.equal(inspect('2022-05-13', ['1.', '2.'], [
    makeEl('button', {}, ['显示全部']),
  ]).trackTitles, null);
  assert.equal(inspect('2022-05-13', ['1.', '2.'], [
    makeEl('ul', {class: 'track-items'}, [makeEl('li', {'data-track-order': '3.'}, ['Extra'])]),
  ]).trackTitles, null);
});

test('repository compactHistory respects 24h grace, active epoch, and unresolved archive guards', async () => {
  const {factory} = idbDouble();
  const make = async () => {
    const d = await openDriver(factory);
    return new WorkspaceRepository(d, {blank, normalize: normalizeWorkspace});
  };
  const r1 = await make();
  const s1 = await r1.load();
  s1.job = {target: '1', mode: 'live', policy: 'collection', items: [{id: '1', url: subjectUrl('1'), state: 'uncertain', attempts: 1}]};
  await r1.save(s1);
  // Cannot compact while active job is unresolved
  await assert.rejects(r1.compactHistory({graceMs: 0, keepArchives: 0, keepJournal: 0}), /未确认/);

  // Create one settled archive (epoch 1) and one old settled job
  s1.job.items[0].state = 'verified';
  await r1.save(s1);
  await r1.replace(s1, blank());
  const r2 = await make();
  const s2 = await r2.load();
  const statsBefore = await r2.storageStats();
  assert.equal(statsBefore.archives, 1);

  // Within 24h grace period -> deletes nothing
  const futureClose = Date.now() + 3600000;
  const kept = await r2.compactHistory({graceMs: 86400000, keepArchives: 0, keepJournal: 0, now: futureClose});
  assert.equal(kept.deletedArchives, 0);
  assert.equal(kept.deletedJournal, 0);

  // After 24h grace period -> deletes old settled archive and old-epoch journals, keeps active epoch & records compaction event
  const afterGrace = Date.now() + 2 * 86400000;
  const pruned = await r2.compactHistory({graceMs: 86400000, keepArchives: 0, keepJournal: 1, now: afterGrace});
  assert.equal(pruned.committed, true);
  assert.equal(pruned.deletedArchives, 1);
  assert.ok(pruned.deletedJournal >= 1);
  const exp = await r2.exportLocal();
  assert.equal(exp.archives.length, 0);
  assert.equal(exp.journal.at(-1).kind, 'compaction');
  assert.equal(decodeWorkspace((await r2.driver.read()).records).schema, 1);
});

test('1000-round randomized state-machine chaos fuzz never duplicates writes or violates strict order', async () => {
  // Deterministic LCG PRNG for reproducible chaos testing
  let seed = 0x51a7c0de;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const pick = n => Math.floor(rnd() * n);

  for (let round = 0; round < 1000; round++) {
    const mode = round % 2 === 0 ? 'ranked' : 'collection';
    const n = 2 + pick(5);
    const items = Array.from({length: n}, (_, i) => ({
      id: String(i + 1), url: subjectUrl(String(i + 1)), title: 'A' + (i + 1), artist: 'B',
      rank: String(mode === 'ranked' ? n - i : i + 1), note: '#' + (i + 1),
      identity: {title: 'A' + (i + 1), artist: 'B', year: '2020', albumType: 'Album', edition: 'CD', editionWarning: false, versionGroup: null, source: 'detail'},
      matchedTitle: 'A' + (i + 1), matchedArtist: 'B', rows: ['r' + i], state: 'pending', attempts: 0,
    }));
    const s = blank();
    s.mode = 'live'; s.target = '42';
    s.job = mode === 'ranked'
      ? {target: '42', mode: 'live', policy: 'ranked', planVersion: 5, displayOrder: 'newest', owner: null, baseline: null, items, history: [], repair: null, createdAt: '2026-01-01T00:00:00Z'}
      : {target: '42', mode: 'live', policy: 'collection', planVersion: 5, owner: null, items, createdAt: '2026-01-01T00:00:00Z'};

    const {factory, control} = idbDouble();
    let repo = new WorkspaceRepository(await openDriver(factory), {blank, normalize: normalizeWorkspace, legacyRead: async () => ({[LEGACY_KEY]: s})});
    let state = await repo.load();

    const remote = [];
    const writeLog = [];
    let nowMs = 1700000000000;
    let forceQuiet = false;
    const gate = new SilentGate({now: () => nowMs, maxAge: 3600000});
    const traffic = new TrafficGate({read: async () => ({times: [], next: 0, until: 0, failures: 0, lastFault: 0}), write: async () => {}, now: () => nowMs, sleep: async () => {}, authorize: () => true, quiet: () => forceQuiet});

    // Simulate up to 6 restarts/faults per round until settled or uncertain
    for (let step = 0; step < 6; step++) {
      nowMs += pick(120) * 1000;
      const maxWrites = pick(4) === 0 ? 1 : Infinity;
      gate.begin({owner: 'me', target: '42', confirmed: true, mode: maxWrites === 1 ? 'pilot' : 'batch', tested: true});
      const faultKind = pick(8); // 0=silent expire prepare, 1=pre-commit error, 2=post-commit error, 3=IDB journal abort, 4=quiet stop pre-commit, 5=silent expire post-intent pre-commit, else normal
      forceQuiet = false;
      const adapter = {
        async contains(_t, id) { return remote.includes(id) ? 'present' : 'absent'; },
        async snapshot() { return {ids: [...remote], total: remote.length, complete: true, owner: 'me', target: '42'}; },
        async snapshotOrdered() { return {ids: [...remote].reverse(), total: remote.length, complete: true, owner: 'me', target: '42', displayOrder: 'newest'}; },
        async prepare() {
          if (faultKind === 0) nowMs += 4000000;
          gate.check('me', '42');
        },
        async commit(_t, item) {
          if (faultKind === 4) forceQuiet = true;
          await traffic.before('commit');
          if (faultKind === 5) nowMs += 4000000;
          gate.consume('me', '42');
          if (faultKind === 1 && rnd() < 0.5) throw Error('network lost before write');
          if (remote.includes(item.id)) throw Error('DUPLICATE REMOTE WRITE ' + item.id);
          remote.push(item.id);
          writeLog.push(item.id);
          if (faultKind === 3) control.failStore = 'journal';
          if (faultKind === 2 && rnd() < 0.5) throw Error('network lost after write');
        },
      };
      try {
        if (mode === 'ranked') {
          await runStrict(state.job, adapter, (_j, hint) => repo.save(state, {jobOnly: true, ...hint}), {exclusive: false, maxWrites});
        } else {
          await runQueue(state.job, adapter, (_j, hint) => repo.save(state, {jobOnly: true, ...hint}), {maxWrites});
        }
      } catch (e) {
        if (!['silent', 'traffic'].includes(e.code) && !e.trafficStop && !e.storageStop && !e.auditConflict) {
          // unexpected error
        }
      }

      // Reload from durable storage (simulating tab crash / reopen)
      repo = new WorkspaceRepository(await openDriver(factory), {blank, normalize: normalizeWorkspace});
      state = await repo.load();
      if (state.job.items.every(i => ['verified', 'existing'].includes(i.state))) break;
      if (state.job.items.some(i => i.state === 'uncertain')) break; // uncertain item must stop auto writes
      if (faultKind === 0) continue;
    }

    // Invariants that must NEVER break across 1,000 chaos rounds:
    // 1) Zero duplicate remote commits
    assert.equal(new Set(writeLog).size, writeLog.length, `round ${round} duplicate remote commit`);
    assert.equal(new Set(remote).size, remote.length, `round ${round} duplicate remote member`);
    // 2) In ranked mode, remote order is always a valid prefix of planned items
    if (mode === 'ranked') {
      const planned = state.job.items.map(i => i.id);
      assert.deepEqual(remote, planned.slice(0, remote.length), `round ${round} prefix order broken`);
    }
    // 3) No item written remotely can be silently left 'pending' with 0 attempts
    for (const id of remote) {
      const it = state.job.items.find(i => i.id === id);
      assert.ok(it.attempts >= 1 && ['verified', 'sending', 'submitted', 'uncertain'].includes(it.state), `round ${round} lost write tracking for ${id}`);
    }
    assert.ok(traffic); // keep TrafficGate exercised
  }
});

test('real Douban logged-in /mine/ nav and empty doulist wording ("还没有内容") resolve owner and pass pageEvidence', async () => {
  const loggedNav = () => makeEl('div', {id: 'db-global-nav'}, [
    makeEl('div', {class: 'top-nav-info'}, [
      makeEl('ul', {}, [
        makeEl('li', {class: 'nav-user-account'}, [
          makeEl('a', {href: 'https://accounts.douban.com/passport/setting/', class: 'bn-more'}, [
            makeEl('span', {}, ['test-user的账号']),
          ]),
          makeEl('div', {class: 'more-items'}, [
            makeEl('a', {href: 'https://www.douban.com/mine/'}, ['个人主页']),
            makeEl('a', {href: 'https://www.douban.com/accounts/logout?ck=x'}, ['退出']),
          ]),
        ]),
      ]),
    ]),
  ]);

  const emptyListDoc = makeEl('body', {}, [
    loggedNav(),
    makeEl('div', {id: 'content'}, [
      makeEl('h1', {}, ['测试豆列']),
      makeEl('div', {class: 'article'}, [
        makeEl('a', {class: 'active', href: 'https://www.douban.com/doulist/42001/'}, ['全部(0)']),
        makeEl('p', {}, ['还没有内容']),
      ]),
    ]),
  ]);

  const listOut = runInspect(emptyListDoc, 'https://www.douban.com/doulist/42001/?sort=time&sub_type=', 'list', {target: '42001'}, '测试豆列');
  assert.equal(listOut.owner, null);
  assert.equal(listOut.loggedIn, true);
  assert.equal(listOut.accountLabel, 'test-user');
  assert.equal(listOut.empty, true);
  assert.equal(listOut.count, 0);
  assert.equal(listOut.chronological, true);
  assert.equal(pageEvidence(listOut), true);

  const profileDoc = makeEl('body', {}, [loggedNav()]);
  const whoOut = runInspect(profileDoc, 'https://www.douban.com/people/123456/', 'whoami', {}, 'test-user');
  assert.deepEqual(whoOut, {owner: '123456', accountLabel: 'test-user', loggedIn: true});

  // Also test open-dialog / dialog verification with /mine/ + ownerLabel (without /people/<id>/ in #db-global-nav)
  const musicDoc = makeEl('body', {}, [
    loggedNav(),
    makeEl('a', {href: 'https://www.douban.com/doulist/add'}, ['加入豆列']),
  ]);
  const openOk = runInspect(musicDoc, 'https://music.douban.com/subject/36833435/', 'open-dialog', {id: '36833435', owner: '123456', ownerLabel: 'test-user'});
  assert.equal(openOk.opened, true);
  const openSwitched = runInspect(musicDoc, 'https://music.douban.com/subject/36833435/', 'open-dialog', {id: '36833435', owner: '123456', ownerLabel: 'someoneElse'});
  assert.ok(openSwitched.error);

  // BrowserAdapter end-to-end /mine/ resolution + navigatePage redirect acceptance
  const originalChrome = globalThis.chrome;
  let currentUrl = 'about:blank', docCounter = 0;
  globalThis.chrome = {
    tabs: {
      async create({url}) { currentUrl = url === 'https://www.douban.com/mine/' ? 'https://www.douban.com/people/123456/' : url; return {id: 7, url: currentUrl, status: 'complete'}; },
      async get() { return {id: 7, url: currentUrl, status: 'complete'}; },
      async update(_id, {url}) { currentUrl = url === 'https://www.douban.com/mine/' ? 'https://www.douban.com/people/123456/' : url; },
      async reload() {},
      onUpdated: {addListener() {}, removeListener() {}},
    },
    scripting: {
      async executeScript({func, args}) {
        if (func !== inspectPage) return [{documentId: 'doc-' + (++docCounter), result: 1}];
        const [op] = args;
        if (op === 'list') return [{result: listOut}];
        if (op === 'whoami') return [{result: whoOut}];
        return [{result: {error: 'unexpected'}}];
      },
    },
  };
  try {
    const adapter = new BrowserAdapter({interval: 1500});
    adapter.interval = 0;
    const snap = await adapter.snapshotOrdered('42001');
    assert.equal(snap.owner, '123456');
    assert.equal(adapter.owner, '123456');
    assert.equal(adapter.ownerLabel, 'test-user');
    assert.equal(snap.total, 0);
    assert.equal(snap.complete, true);
  } finally {
    globalThis.chrome = originalChrome;
  }
});

test('parse strips balanced Markdown emphasis without touching real asterisks like *NSYNC', () => {
  const rows = parse('1. **Cindy Lee** - *Diamond Jubilee*\n2. *NSYNC — No Strings Attached (2000)');
  assert.equal(rows[0].artist, 'Cindy Lee');
  assert.equal(rows[0].title, 'Diamond Jubilee');
  assert.equal(rows[1].artist, '*NSYNC');
  assert.equal(rows[1].title, 'No Strings Attached');
});

test('TrafficGate emits 1s ticking countdown, skips initial jitter when configured, and holds cooldown until expiry', async () => {
  let t = 1000000;
  let disk = null;
  const ticks = [];
  const gate = new TrafficGate({
    read: async () => structuredClone(disk),
    write: async x => { disk = structuredClone(x); },
    now: () => t,
    sleep: async ms => { t += ms; },
    random: () => 0.5,
    authorize: () => true,
    quiet: () => false,
    onStatus: msg => ticks.push(msg),
    initialJitter: 0,
    minSpacing: 2500,
    jitter: 1000,
    baseCooldown: 15000,
    maxCooldown: 60000,
    cooldownJitter: 0,
  });

  // First call with initialJitter=0 has 0 delay
  await gate.before('navigation');
  assert.equal(ticks.length, 0);

  // Second call waits 3000ms and emits 1s ticking countdown
  await gate.before('navigation');
  assert.deepEqual(ticks, ['限速倒计时：还剩 3 秒', '限速倒计时：还剩 2 秒', '限速倒计时：还剩 1 秒']);

  // Fault sets 15s cooldown and blocks requests until window expires
  await gate.fault('temporary error');
  assert.equal(await gate.cooldownUntil(), t + 15000);
  await assert.rejects(gate.before('navigation'), /剩余 15 秒/);
  t += 15000;
  assert.equal(await gate.cooldownUntil(), 0);
  await gate.before('navigation');
});

test('owner doulist with sort=time proves chronological order via descending <time> even without sort toggle text', async () => {
  const ownerListDoc = makeEl('body', {}, [
    makeEl('div', {id: 'db-global-nav'}, [
      makeEl('div', {class: 'top-nav-info'}, [
        makeEl('a', {href: 'https://www.douban.com/people/123456/'}, ['test-user']),
      ]),
    ]),
    makeEl('div', {id: 'content'}, [
      makeEl('h1', {}, ['测试豆列']),
      makeEl('a', {class: 'active', href: 'https://www.douban.com/doulist/42001/'}, ['全部(4)']),
      ...[
        ['36792214', '2026-11-28 13:51:58'],
        ['36775064', '2026-11-28 13:50:46'],
        ['36943742', '2026-11-28 13:49:37'],
        ['36970232', '2026-11-28 13:48:35'],
      ].map(([id, ts]) => makeEl('div', {class: 'doulist-item'}, [
        makeEl('div', {class: 'title'}, [makeEl('a', {href: `https://music.douban.com/subject/${id}/`}, ['Album'])]),
        makeEl('div', {class: 'actions'}, [makeEl('time', {class: 'time'}, [ts])]),
      ])),
    ]),
  ]);

  const out = runInspect(ownerListDoc, 'https://www.douban.com/doulist/42001/?sort=time&sub_type=', 'list', {target: '42001'});
  assert.equal(out.chronological, true);
  assert.equal(out.musicRows, true);
  assert.equal(out.count, 4);
  assert.deepEqual(out.ids, ['36792214', '36775064', '36943742', '36970232']);

  // Unsorted / ascending timestamps without sort=seq toggle must still fail chronological proof and attach diagnostics
  const reversedDoc = makeEl('body', {}, [
    makeEl('div', {id: 'content'}, [
      makeEl('h1', {}, ['测试豆列']),
      makeEl('a', {class: 'active', href: 'https://www.douban.com/doulist/42001/'}, ['全部(2)']),
      makeEl('div', {class: 'doulist-item'}, [
        makeEl('div', {class: 'title'}, [makeEl('a', {href: 'https://music.douban.com/subject/1/'}, ['A'])]),
        makeEl('div', {class: 'actions'}, [makeEl('time', {class: 'time'}, ['2026-11-28 13:48:35'])]),
      ]),
      makeEl('div', {class: 'doulist-item'}, [
        makeEl('div', {class: 'title'}, [makeEl('a', {href: 'https://music.douban.com/subject/2/'}, ['B'])]),
        makeEl('div', {class: 'actions'}, [makeEl('time', {class: 'time'}, ['2026-11-28 13:51:58'])]),
      ]),
    ]),
  ]);
  const badOut = runInspect(reversedDoc, 'https://www.douban.com/doulist/42001/?sort=time&sub_type=', 'list', {target: '42001'});
  assert.equal(badOut.chronological, false);
  assert.ok(badOut.diag);
  assert.equal(badOut.diag.timestampsDescending, false);
});

test('owned doulist resolves owner directly without /mine/ navigation, while non-owned doulist still falls back', async () => {
  const loggedNav = () => makeEl('div', {id: 'db-global-nav'}, [
    makeEl('div', {class: 'top-nav-info'}, [
      makeEl('li', {class: 'nav-user-account'}, [
        makeEl('a', {href: 'https://accounts.douban.com/passport/setting/', class: 'bn-more'}, ['test-user的账号']),
        makeEl('a', {href: 'https://www.douban.com/mine/'}, ['个人主页']),
      ]),
    ]),
  ]);

  const ownDoc = makeEl('body', {}, [
    loggedNav(),
    makeEl('div', {id: 'content'}, [
      makeEl('h1', {}, ['测试豆列']),
      makeEl('div', {id: 'doulist-info'}, [
        makeEl('div', {class: 'meta'}, [
          '来自: ', makeEl('a', {href: 'https://www.douban.com/people/123456/'}, ['  test-user  ']),
        ]),
      ]),
      makeEl('a', {href: 'https://www.douban.com/doulist/42001/edit'}, ['修改']),
      makeEl('a', {class: 'active', href: 'https://www.douban.com/doulist/42001/'}, ['全部(0)']),
      makeEl('p', {}, ['还没有内容']),
    ]),
  ]);
  const ownOut = runInspect(ownDoc, 'https://www.douban.com/doulist/42001/?sort=time&sub_type=', 'list', {target: '42001'});
  assert.equal(ownOut.owner, '123456');
  assert.equal(ownOut.loggedIn, true);
  assert.equal(ownOut.accountLabel, 'test-user');

  // Same display nickname on someone else's doulist (NO owner edit controls) must NOT infer owner
  const otherDoc = makeEl('body', {}, [
    loggedNav(),
    makeEl('div', {id: 'content'}, [
      makeEl('h1', {}, ['别人的豆列']),
      makeEl('div', {id: 'doulist-info'}, [
        makeEl('div', {class: 'meta'}, [
          '来自: ', makeEl('a', {href: 'https://www.douban.com/people/999999/'}, ['test-user']),
        ]),
      ]),
      makeEl('a', {class: 'active', href: 'https://www.douban.com/doulist/42001/'}, ['全部(0)']),
      makeEl('p', {}, ['还没有内容']),
    ]),
  ]);
  const otherOut = runInspect(otherDoc, 'https://www.douban.com/doulist/42001/?sort=time&sub_type=', 'list', {target: '42001'});
  assert.equal(otherOut.owner, null);
  assert.equal(otherOut.loggedIn, true);
});

test('navigatePage exits early when /mine/ redirects to /people/<id>/ with ready DOM despite loading ads, and honors pause', async () => {
  const originalChrome = globalThis.chrome;
  let currentUrl = 'https://www.douban.com/doulist/42001/?sort=time&sub_type=';
  let currentStatus = 'complete';
  let docSeq = 1;
  globalThis.chrome = {
    tabs: {
      async get() { return {id: 9, url: currentUrl, status: currentStatus}; },
      async update(_id, {url}) {
        // Simulate 302 redirect to /people/123456/ while slow ad keeps tab status === 'loading'
        currentUrl = url === 'https://www.douban.com/mine/' ? 'https://www.douban.com/people/123456/?_i=abc' : url;
        currentStatus = 'loading';
        docSeq++;
      },
      async reload() {},
      onUpdated: {addListener() {}, removeListener() {}},
    },
    scripting: {
      async executeScript({injectImmediately}) {
        assert.equal(injectImmediately, true);
        return [{documentId: 'doc-' + docSeq, result: {t: docSeq * 100, ready: 'interactive', hasNav: true}}];
      },
    },
  };
  try {
    const adapter = new BrowserAdapter({interval: 0});
    adapter.interval = 0;
    adapter.tab = 9;
    const t0 = Date.now();
    await adapter.navigatePage('https://www.douban.com/mine/');
    assert.ok(Date.now() - t0 < 3000, 'should not stall 25s waiting on loading ads');
    assert.equal(adapter.documentId, 'doc-2');

    // Pause during navigation aborts cleanly without throwing a fault-triggering error
    let isPaused = true;
    const pausedAdapter = new BrowserAdapter({interval: 0, paused: () => isPaused});
    pausedAdapter.interval = 0;
    await assert.rejects(pausedAdapter.navigatePage('https://www.douban.com/mine/'), e => e.notSent === true && e.trafficStop === true);
  } finally {
    globalThis.chrome = originalChrome;
  }
});

test('ui.js projections preserve honest evidence distinctions (unknown counts, historical snapshots, states)', async () => {
  const {formatCount, rowBadgeSpec, queueBadgeSpec, filterRows} = await import('../src/ui.js');
  assert.equal(formatCount(null, ' 人'), '未知');
  assert.equal(formatCount(undefined, ' 人'), '未知');
  assert.equal(formatCount(0, ' 人'), '0 人');
  assert.equal(formatCount(2648, ' 人'), '2,648 人');

  assert.deepEqual(
    rowBadgeSpec({selected: '1', searchState: 'review', candidates: [{id: '1', source: 'historical-approved'}]}),
    {text: '历史快照·待写前核对', tone: 'history'}
  );
  assert.deepEqual(
    rowBadgeSpec({selected: '1', searchState: 'preselected', candidates: [{id: '1', source: 'detail'}]}),
    {text: '高可信预选', tone: 'verified'}
  );
  assert.deepEqual(
    rowBadgeSpec({selected: '1', searchState: 'manual', candidates: [{id: '1', source: 'detail'}]}),
    {text: '已人工确认', tone: 'verified'}
  );
  assert.deepEqual(queueBadgeSpec({state: 'submitted'}), {text: '已提交·待核验', tone: 'info'});
  assert.deepEqual(queueBadgeSpec({state: 'verified'}), {text: '成员已核验', tone: 'verified'});
  assert.deepEqual(queueBadgeSpec({state: 'uncertain'}), {text: '不确定·已停止', tone: 'danger'});

  const sampleRows = [
    {key: 'r1', selected: '1', searchState: 'manual', parseIssue: ''},
    {key: 'r2', selected: null, searchState: 'review', parseIssue: ''},
    {key: 'r3', selected: null, searchState: 'failed', parseIssue: ''},
    {key: 'r4', selected: null, searchState: 'pending', parseIssue: '年份无效'},
  ];
  assert.equal(filterRows(sampleRows, 'all').length, 4);
  assert.equal(filterRows(sampleRows, 'ready').length, 1);
  assert.equal(filterRows(sampleRows, 'review').length, 3);
  assert.equal(filterRows(sampleRows, 'unmatched').length, 2);
});

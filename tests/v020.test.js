import {test} from 'node:test';
import assert from 'node:assert/strict';
import {match, subjectUrl} from '../src/core.js';
import {BrowserAdapter} from '../src/site.js';
import {blank, cacheKey, getCache, putCache} from '../src/store.js';
import {resolveCandidates} from '../src/remembered.js';
import {DAY, TrafficGate} from '../src/traffic.js';

const row = {artist: 'Band', title: 'Record', year: '1970', edition: ''};
const group = 'https://music.douban.com/albums/100';
const detail = (id, patch = {}) => ({
  ...row, id, url: subjectUrl(id), source: 'detail', albumType: '专辑',
  edition: '专辑 / CD', ratingState: 'exact', ratingCount: 100, ...patch,
});
const member = (id, patch = {}) => detail(id, {versionGroup: group, groupComplete: true, ...patch});
const low = (id, patch = {}) => member(id, {ratingState: 'low-or-none', ratingCount: null, ...patch});
const card = (id, patch = {}) => ({id, title: row.title, meta: 'Band / 1970 / 专辑', ...patch});

test('same-tier exact votes use 100 and twice second place, independent of total share or input order', () => {
  const candidates = [member('1', {ratingCount: 300}), member('2', {ratingCount: 150}), member('3'), member('4')];
  for (let i = 0; i < candidates.length; i++) {
    const shuffled = candidates.slice(i).concat(candidates.slice(0, i));
    const result = match(row, shuffled);
    assert.equal(result.selected, '1');
    assert.match(result.recommendation, /46\.2%/);
  }
  assert.equal(match(row, [member('1'), member('2', {ratingCount: 50})]).selected, '1');
  for (const [first, second] of [[100, 51], [90, 1], [500, 499]]) {
    assert.equal(match(row, [member('1', {ratingCount: first}), member('2', {ratingCount: second})]).searchState, 'review');
  }
});

test('explicit low ratings, missing counts, and read-detail lock protection stay distinct', () => {
  const compare = (count, ...others) => match(row, [member('1', {ratingCount: count}), ...others]);
  assert.equal(compare(49, low('2')).searchState, 'review');
  assert.equal(compare(50, low('2')).selected, '1');
  assert.equal(compare(500, low('2', {listenedCount: 500})).selected, '1');
  assert.equal(compare(500, low('2', {listenedCount: 800})).decisionReasons[0].code, 'rating-lock');
  assert.equal(compare(500, low('2', {listenedCount: 800, source: 'version-summary'})).selected, '1');
  assert.equal(compare(500, low('2'), member('3', {ratingState: 'missing'})).decisionReasons[0].code, 'rating-missing');
  assert.equal(compare(500, member('2', {ratingCount: 250}), low('3', {listenedCount: 800})).searchState, 'review');
  const allLow = match(row, [low('1', {listenedCount: 40}), low('2', {listenedCount: 80}), low('3')]);
  assert.equal(allLow.searchState, 'review');
  assert.deepEqual(allLow.candidates.map(c => c.id), ['2', '1', '3']);
});

test('a verified original survives an unrelated reissue and a capped search', () => {
  const main = member('1401808', {ratingCount: 3979, retrievalTruncated: true});
  const reissue = member('2', {ratingState: 'missing', year: '2010', edition: 'Anniversary Box Set'});
  assert.equal(match(row, [main, reissue]).selected, main.id);
  const sameTier = {...reissue, year: row.year, edition: '专辑 / CD'};
  assert.equal(match(row, [main, sameTier]).searchState, 'review');
});

test('strong dual credits respect exact solo matches, 3+ performers, and protected spellings', () => {
  const source = {...row, artist: 'The Mahavishnu Orchestra', title: 'The Inner Mounting Flame', year: '1971'};
  const duet = detail('1526455', {title: source.title, year: source.year, artist: 'John McLaughlin / Mahavishnu Orchestra',
    artistCredits: ['John McLaughlin', 'Mahavishnu Orchestra']});
  const selected = match(source, [duet]);
  assert.equal(selected.selected, duet.id);
  assert.equal(selected.decisionReasons[0].code, 'artist-two-credits');
  const solo = {...duet, id: '3', url: subjectUrl('3'), artist: 'Mahavishnu Orchestra', artistCredits: ['Mahavishnu Orchestra']};
  assert.equal(match(source, [duet, solo]).selected, '3');
  assert.equal(match(source, [{...duet, artistCredits: [...duet.artistCredits, 'Guest']}]).selected, null);
  for (const [input, actual] of [['The Band', 'Band'], ['The The', 'The'], ['がく', 'かく'], ['AC', 'AC/DC']]) {
    assert.equal(match({...row, artist: input}, [detail('1', {artist: actual, artistCredits: [actual]})]).selected, null);
  }
  assert.equal(match({...row, title: 'BRAT+'}, [detail('1', {title: 'BRAT'})]).selected, null);
  assert.equal(match({...row, title: 'BRAT+'}, [detail('1', {title: 'BRAT'})]).searchState, 'review');
});

test('weak title evidence becomes suggested and performs no second query', async () => {
  const adapter = new BrowserAdapter();
  let queries = 0;
  adapter.navigate = async () => {};
  adapter.op = async () => { queries++; return {ids: ['1'], cards: [card('1', {title: 'Album: Record [Explicit]'})]}; };
  adapter.detail = async () => detail('1', {title: 'Album: Record [Explicit]'});
  const candidates = await adapter.search(row);
  const result = match(row, candidates);
  assert.equal(result.searchState, 'suggested');
  assert.equal(result.selected, null);
  assert.equal(result.suggestedId, '1');
  assert.equal(queries, 1);
  assert.equal(match({...row, artist: 'Three Band Members'}, [detail('2', {artist: 'T.B.M.'})]).searchState, 'suggested');
});

test('a true twin at card 55 blocks early stop; an unrelated card still costs no detail', async () => {
  const adapter = new BrowserAdapter();
  const visits = [];
  adapter.navigate = async url => { visits.push(url); };
  adapter.detail = async url => {
    visits.push(url);
    return url === subjectUrl('1') ? detail('1', {ratingCount: 33}) : detail('2', {ratingCount: 10402});
  };
  const noise = Array.from({length: 53}, (_, i) => card(String(1000 + i), {title: 'Other record', meta: 'Other / 2020'}));
  adapter.op = async () => ({cards: [card('1', {ratingCount: 33}), ...noise]});
  assert.equal(match(row, await adapter.search(row)).selected, '1');
  assert.equal(visits.length, 2);
  visits.length = 0;
  adapter.op = async () => ({cards: [card('1', {ratingCount: 33}), ...noise, card('2', {ratingCount: 10402})]});
  const result = match(row, await adapter.search(row));
  assert.equal(result.searchState, 'review');
  assert.deepEqual(new Set(visits.slice(1)), new Set([subjectUrl('1'), subjectUrl('2')]));
});

test('verified ungrouped albums with different formats preselect the most rated representative through search', async () => {
  const adapter = new BrowserAdapter();
  adapter.navigate = async () => {};
  adapter.op = async () => ({cards: [
    card('1', {meta: 'Band / 1970-05-13 / 专辑 / CD', ratingCount: 10403}),
    card('2', {meta: 'Band / 1970-05-13 / 专辑 / 数字', ratingCount: 33}),
  ]});
  const details = new Map([
    [subjectUrl('1'), detail('1', {ratingCount: 10403, releaseDate: '1970-05-13',
      trackTitles: ['Intro', 'A Song (feat. Taylour)', 'Finale']})],
    [subjectUrl('2'), detail('2', {edition: '专辑 / 数字', ratingCount: 33, releaseDate: '1970-05-13',
      trackTitles: ['Intro', 'A Song (feat. Tylour)', 'Finale']})],
  ]);
  adapter.detail = async url => details.get(url);

  const candidates = await adapter.search(row);
  const result = match(row, candidates);
  assert.equal(candidates.trace.at(-1).navigation, 3);
  assert.equal(result.searchState, 'preselected');
  assert.equal(result.selected, '1');
  assert.equal(result.decisionReasons[0].code, 'album-representative');
  assert.match(result.recommendation, /3 首/);
  assert.equal(match({...row, edition: 'Digital'}, candidates).searchState, 'review');
  assert.equal(match(row, [...candidates].reverse()).selected, '1');
});

test('ungrouped representative selection distinguishes standard tracks, conflicts and exact count boundaries', () => {
  const stable = {releaseDate: '1970-05-13', trackTitles: ['Intro', 'A Song', 'Finale']};
  const anchor = detail('1', {...stable, ratingCount: 100});
  const rival = detail('2', {...stable, ratingCount: 50, edition: '专辑 / 黑胶'});
  assert.equal(match(row, [anchor, rival]).selected, '1');
  assert.equal(match(row, [anchor, {...rival, releaseDate: ''}]).selected, '1');
  assert.equal(match(row, [anchor, {...rival, releaseDate: '1970-05-14'}]).selected, '1');
  assert.equal(match(row, [anchor, {...rival, trackTitles: ['Intro', 'A Song', 'Finale', 'Encore']}]).selected, '1');
  assert.equal(match(row, [anchor, {...rival, trackTitles: ['Intro', 'A Song']}]).selected, '2');
  for (const patch of [
    {trackTitles: null},
    {trackTitles: ['Intro', 'Finale', 'A Song']},
    {trackTitles: ['Intro', 'A Song (Live)', 'Finale']},
    {trackTitles: ['Intro', 'Encore', 'A Song', 'Finale']},
    {ratingCount: 51},
    {ratingState: 'missing', ratingCount: null},
    {versionGroup: group},
    {source: 'version-summary'},
  ]) {
    assert.equal(match(row, [anchor, {...rival, ...patch}]).searchState, 'review', JSON.stringify(patch));
  }
  assert.equal(match(row, [{...anchor, ratingCount: 99}, {...rival, ratingCount: 1}]).searchState, 'review');
  for (const albumType of ['单曲', 'EP']) {
    const otherType = {...rival, albumType, edition: albumType + ' / CD', ratingCount: 500};
    assert.equal(match(row, [anchor, otherType]).selected, '1');
    assert.equal(match(row, [otherType]).selected, null);
  }
});

test('verified ungrouped albums use the 50-person rule against explicitly low ratings', () => {
  const tracks = ['Intro', 'A Song', 'Finale'];
  const base = detail('1', {trackTitles: tracks, ratingCount: 50, releaseDate: '1970-05-13', publisher: 'Fire Talk Records'});
  const lowRival = detail('2', {trackTitles: tracks, ratingState: 'low-or-none', ratingCount: null,
    releaseDate: base.releaseDate, publisher: 'Fire Talk'});
  assert.equal(match(row, [base, lowRival]).selected, '1');
  assert.equal(match(row, [{...base, ratingCount: 49}, lowRival]).searchState, 'review');
  assert.equal(match(row, [base, {...lowRival, listenedCount: 51}]).decisionReasons[0].code, 'rating-lock');
  const noTrackList = {...lowRival, trackListState: 'absent', trackTitles: null};
  assert.equal(match(row, [base, noTrackList]).selected, '1');
  for (const patch of [{publisher: 'Something Else'}, {releaseDate: ''}, {releaseDate: '1970-05-14'},
    {trackListState: 'unreadable'}, {ratingState: 'missing'}]) {
    assert.equal(match(row, [base, {...noTrackList, ...patch}]).searchState, 'review');
  }
});

test('track evidence ignores formatting and a corroborated transcription difference, but preserves version labels', () => {
  const sequence = ['Goodbye Evergreen', 'A&W', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
  const fields = {releaseDate: '1970-05-13', publisher: 'Album Label'};
  const high = detail('1', {...fields, ratingCount: 100, trackTitles: sequence});
  const alternate = detail('2', {...fields, ratingCount: 50, publisher: 'Album Label Records',
    trackTitles: ['– Goodnight Evergreen', '"AW"\t4:21', ...sequence.slice(2)]});
  assert.equal(match(row, [high, alternate]).selected, '1');
  assert.equal(match(row, [high, {...alternate, publisher: 'Other Label'}]).searchState, 'review');
  assert.equal(match(row, [high, {...alternate, releaseDate: '1970-05-14'}]).searchState, 'review');
  assert.equal(match(row, [high, {...alternate, trackTitles: ['Goodbye Evergreen (Acoustic)', ...sequence.slice(1)]}]).searchState, 'review');
});

test('real search-card bilingual title layout ranks the known originals before exact-titled reissues', async () => {
  const inputs = [
    ['Miles Davis', 'Bitches Brew', '1970', '1401808', '泼妇酿酒'],
    ['Keith Jarrett', 'The Köln Concert', '1975', '1394580', '科隆音乐会'],
  ];
  for (const [artist, title, year, id, alternate] of inputs) {
    const input = {...row, artist, title, year};
    const adapter = new BrowserAdapter();
    adapter.navigate = async () => {};
    adapter.op = async () => ({cards: [
      card('9', {title, meta: artist + ' / 2002-06-05 / Extra tracks / Audio CD'}),
      card(id, {title: title + ' / ' + alternate, meta: artist + ' / ' + year + ' / 专辑 / 黑胶'}),
    ]});
    const details = [];
    adapter.detail = async url => {
      details.push(url);
      return detail(id, {...input, edition: '专辑 / 黑胶'});
    };
    const result = await adapter.search(input);
    assert.deepEqual(details, [subjectUrl(id)]);
    assert.equal(match(input, result).selected, id);
  }
});

test('an Abbey Road card with two translated aliases receives a detail read before competing editions', async () => {
  const input = {...row, artist: 'The Beatles', title: 'Abbey Road', year: '1969'};
  const tracks = ['Come Together', 'Something', "Maxwell's Silver Hammer", 'Oh! Darling', "Octopus's Garden",
    "I Want You (She's So Heavy)", 'Here Comes the Sun', 'Because', 'You Never Give Me Your Money', 'Sun King',
    'Mean Mr. Mustard', 'Polythene Pam', 'She Came in Through the Bathroom Window', 'Golden Slumbers',
    'Carry That Weight', 'The End'];
  const release = {...input, releaseDate: '1969-09-26', publisher: 'Capitol', trackListState: 'complete'};
  for (const vinylCount of [2530, 70000]) {
    const original = detail('1401361', {...release, ratingCount: 30731, edition: '专辑 / Audio CD',
      trackTitles: [...tracks, 'Her Majesty'], versionGroup: group});
    const vinyl = detail('27110924', {...release, publisher: 'capitol', ratingCount: vinylCount,
      trackTitles: tracks, edition: '专辑 / 黑胶'});
    const version = detail('3532916', {...input, artist: 'Beatles', ratingCount: 1927,
      edition: '专辑 / CD', source: 'version-summary', versionGroup: group});
    const adapter = new BrowserAdapter();
    const visited = [];
    adapter.navigate = async () => {};
    adapter.op = async op => op === 'versions' ? {items: [original, version], complete: true} : {cards: [
      card(vinyl.id, {title: 'Abbey Road / 艾比路', meta: 'The Beatles / 1969-09-26 / 专辑 / 黑胶', ratingCount: vinylCount}),
      card(original.id, {title: 'Abbey Road / 艾比大街 / 阿比路', meta: 'The Beatles / 1969-09-26 / 专辑 / Audio CD', ratingCount: 30731}),
      card(version.id, {title: 'Abbey Road', meta: 'Beatles / 1969 / 专辑 / CD', ratingCount: 1927}),
      card('3', {title: 'Abbey Road / Let It Be / Rubber Soul', meta: 'The Beatles / 1969 / 专辑 / CD', ratingCount: 50000}),
    ]};
    adapter.detail = async url => {
      const candidate = [original, vinyl].find(item => item.url === url);
      assert.ok(candidate, 'Only the two competing editions require details');
      visited.push(candidate.id);
      return candidate;
    };
    const candidates = await adapter.search(input);
    const [winner, runner] = vinylCount > 30731 ? [vinyl, original] : [original, vinyl];
    assert.deepEqual(visited, [winner.id, runner.id]);
    assert.equal(candidates.trace.filter(step => step.stage === 'versions').length, 1);
    const result = match(input, candidates);
    assert.equal(result.selected, winner.id);
    assert.equal(result.decisionReasons[0].code, 'album-representative');
    assert.match(result.recommendation, /组外曲目表少列末尾一首/);
  }
});

test('grouped and ungrouped albums require a verified release date, label, and track sequence before comparing ratings', () => {
  const tracks = Array.from({length: 10}, (_, index) => `Track ${index + 1}`);
  const release = {releaseDate: '1970-05-13', publisher: 'Album Label', trackListState: 'complete'};
  const grouped = member('1', {...release, trackTitles: tracks, ratingCount: 100});
  const outside = detail('2', {...release, trackTitles: tracks, ratingCount: 50});
  assert.equal(match(row, [grouped, outside]).selected, '1');
  for (const patch of [
    {releaseDate: ''}, {releaseDate: '1970-05-14'}, {publisher: ''}, {publisher: 'Another Label'},
    {trackListState: 'unreadable'}, {trackTitles: tracks.slice(0, -2)},
    {trackTitles: [...tracks, 'Encore']}, {trackTitles: [...tracks].reverse()},
    {trackTitles: [...tracks.slice(0, -1), 'Track 10 (Acoustic)']},
    {versionGroup: 'https://music.douban.com/albums/101'}, {groupConflict: true}, {searchUnresolved: true},
    {source: 'version-summary'}, {ratingState: 'missing'}, {ratingCount: 51},
  ]) {
    assert.equal(match(row, [grouped, {...outside, ...patch}]).searchState, 'review', JSON.stringify(patch));
  }
  assert.equal(match(row, [{...grouped, groupComplete: undefined}, outside]).searchState, 'review');
  assert.equal(match(row, [{...grouped, groupComplete: false}, outside]).searchState, 'review');
});

test('Q1 accent fallback retrieves and records the Köln case', async () => {
  const adapter = new BrowserAdapter();
  adapter.navigate = async () => {};
  const input = {...row, artist: 'Keith Jarrett', title: 'The Köln Concert', year: '1975'};
  adapter.op = async (_, args) => args.query.includes('Köln') ? {empty: true, ids: []} : {
    cards: [card('1394580', {title: 'The Koln Concert', meta: 'Keith Jarrett / 1975 / 专辑'})],
  };
  adapter.detail = async () => detail('1394580', {...input, title: 'The Koln Concert', edition: '专辑 / CD'});
  const result = await adapter.search(input);
  assert.equal(match(input, result).selected, '1394580');
  assert.deepEqual(result.trace.map(step => step.stage), ['Q0', 'Q1', 'detail', 'decision']);
  assert.match(result.trace[1].query, /Koln/);
});

test('typed offline pause preserves current-row cards and details, and continuation reads just the remaining rival', async () => {
  const adapter = new BrowserAdapter();
  let queries = 0;
  const visited = [];
  let saved;
  adapter.navigate = async () => {};
  adapter.op = async () => { queries++; return {cards: [card('1'), card('2')]}; };
  adapter.detail = async url => {
    visited.push(url);
    if (url === subjectUrl('2')) throw Object.assign(Error('offline'), {code: 'offline', notSent: true, searchPaused: true});
    return detail('1');
  };
  await assert.rejects(adapter.search(row, {onCheckpoint: value => { saved = value; }}), {code: 'offline'});
  assert.equal(saved.navigations, 2);
  assert.equal(saved.items.length, 1);
  adapter.detail = async url => { visited.push(url); return detail('2'); };
  const result = await adapter.search(row, {checkpoint: saved});
  assert.equal(match(row, result).searchState, 'review');
  assert.equal(queries, 1);
  assert.deepEqual(visited, [subjectUrl('1'), subjectUrl('2'), subjectUrl('2')]);
});

test('search retries a confirmed read timeout once and honors site blocks and the rolling retry cap', async () => {
  let now = 1000000;
  let disk = null;
  const traffic = new TrafficGate({
    read: async () => disk, write: async value => { disk = structuredClone(value); },
    now: () => now, quiet: () => false, cooldownJitter: 0, random: () => 0,
    sleep: async ms => { now += ms; },
  });
  const adapter = new BrowserAdapter({traffic});
  adapter.navigate = async () => {};
  adapter.op = async () => ({cards: [card('1')]});
  let tries = 0;
  adapter.detail = async () => {
    tries++;
    const error = Object.assign(Error('timed out'), {code: 'read-timeout', phase: 'search', responseStatus: 200});
    await traffic.fault(error);
    throw error;
  };
  await assert.rejects(adapter.search(row), {code: 'read-timeout'});
  assert.equal(tries, 2);
  assert.equal(disk.until, 0);
  assert.equal(disk.readRetryTimes.length, 1);
  assert.equal(now, 1005000);
  await traffic.readSucceeded();
  assert.equal(await traffic.reserveReadRetry(), true);
  assert.equal(await traffic.reserveReadRetry(), true);
  assert.equal(await traffic.reserveReadRetry(), false);
  await traffic.fault({code: 'restricted', phase: 'search', responseStatus: 429});
  assert.ok(disk.until - now >= DAY);
  await assert.rejects(traffic.reserveReadRetry(), /冷却/);
});

test('aliases isolate caches and a fresh search bypasses both cache and old row checkpoints', async () => {
  const state = blank();
  const a = {Band: ['艺人', '別名']};
  assert.equal(cacheKey(row, a), cacheKey(row, {Band: ['別名', '艺人']}));
  putCache(state, row, [detail('1')]);
  state.aliases = a;
  assert.equal(getCache(state, row), null);
  putCache(state, row, [detail('2')]);
  const savedRow = {...row, searchCheckpoint: {key: cacheKey(row, a), version: state.matcherVersion, cursor: {navigations: 2}}};
  const adapter = {search: async (input, options) => {
    assert.deepEqual(options.aliases, a);
    assert.equal(options.checkpoint, null);
    return [detail('3')];
  }};
  assert.equal((await resolveCandidates(state, savedRow, adapter, {forceFreshSearch: true})).selected, '3');
});

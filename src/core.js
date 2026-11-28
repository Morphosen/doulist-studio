import { canonicalPick } from './versions.js';

export const BUILTIN_ALIASES = {
  'The Beatles': ['披头士', '披头士乐队', '甲壳虫', '甲壳虫乐队'],
  'Radiohead': ['电台司令'],
  'Pink Floyd': ['平克·弗洛伊德', '平克弗洛伊德'],
  'David Bowie': ['大卫·鲍伊', '大卫鲍伊'],
  'Bob Dylan': ['鲍勃·迪伦', '鲍勃迪伦'],
  'Nirvana': ['涅槃', '涅槃乐队'],
  'Queen': ['皇后乐队', '皇后'],
  'The Velvet Underground': ['地下丝绒'],
  'The Rolling Stones': ['滚石乐队'],
  'Led Zeppelin': ['齐柏林飞艇'],
  'The Beach Boys': ['海滩男孩'],
  'Prince': ['王子'],
  'Michael Jackson': ['迈克尔·杰克逊', '迈克尔杰克逊'],
  'Taylor Swift': ['泰勒·斯威夫特', '泰勒斯威夫特'],
  'Kanye West': ['坎耶·维斯特', '侃爷'],
  'Kendrick Lamar': ['肯德里克·拉马尔'],
  'Frank Ocean': ['弗兰克·奥申'],
  'Björk': ['Bjork', '比约克'],
  'Daft Punk': ['傻朋克', '蠢朋克'],
  'Joy Division': ['快乐小分队'],
  'The Smiths': ['史密斯乐队'],
  'Talking Heads': ['传声头像'],
  'Fleetwood Mac': ['佛利伍麦克'],
  'Miles Davis': ['迈尔斯·戴维斯'],
  'John Coltrane': ['约翰·科尔特兰'],
  'Joni Mitchell': ['琼尼·米切尔'],
  'Stevie Wonder': ['史蒂夫·旺达'],
  'Marvin Gaye': ['马文·盖伊'],
  'Bob Marley': ['鲍勃·马利'],
  'Massive Attack': ['大举进攻'],
  'Portishead': ['波蒂斯黑德'],
  'My Bloody Valentine': ['我的血腥情人节'],
  'Oasis': ['绿洲', '绿洲乐队'],
  'Blur': ['污点乐队', '模糊乐队'],
  'Coldplay': ['酷玩', '酷玩乐队'],
  'Charli XCX': ['查莉XCX'],
  '周杰伦': ['周杰倫', 'Jay Chou'],
  '王菲': ['Faye Wong'],
  '陈奕迅': ['陳奕迅', 'Eason Chan'],
  '张国荣': ['張國榮', 'Leslie Cheung'],
  '林忆莲': ['林憶蓮', 'Sandy Lam'],
  '陶喆': ['David Tao'],
  '万能青年旅店': ['萬能青年旅店'],
  '草东没有派对': ['草東沒有派對'],
  '坂本龙一': ['坂本龍一', 'Ryuichi Sakamoto'],
  '宇多田光': ['Hikaru Utada'],
  '椎名林檎': ['Sheena Ringo'],
  '久石让': ['久石讓', 'Joe Hisaishi'],
};

export const norm = s =>
  String(s ?? '')
    .normalize('NFKC')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[’'`\u200B-\u200D\uFEFF]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');

export function subjectId(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' &&
      u.hostname === 'music.douban.com' &&
      !u.port &&
      !u.username &&
      !u.password
      ? u.pathname.match(/^\/subject\/(\d+)\/?$/)?.[1] ?? null
      : null;
  } catch {
    return null;
  }
}

export function listId(value) {
  if (/^\d+$/.test(value)) return value;
  try {
    const u = new URL(value);
    return u.origin === 'https://www.douban.com' && !u.username && !u.password
      ? u.pathname.match(/^\/doulist\/(\d+)\/?$/)?.[1] ?? null
      : null;
  } catch {
    return null;
  }
}

export const subjectUrl = id => `https://music.douban.com/subject/${id}/`;
export const listUrl = id => `https://www.douban.com/doulist/${id}/`;

export function csv(text, sep = ',') {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let after = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
        after = true;
      } else {
        cell += c;
      }
      continue;
    }
    if (c === '"' && !cell && !after) {
      quoted = true;
      continue;
    }
    if (c === sep) {
      row.push(cell);
      cell = '';
      after = false;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      after = false;
    } else {
      if (after || c === '"') throw Error('CSV 引号格式错误');
      cell += c;
    }
  }
  if (quoted) throw Error('CSV 引号未闭合');
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter(r => r.some(x => x.trim()));
}

const heads = {
  rank: ['rank', 'ranking', '排名', '序号', 'position', '#'],
  artist: ['artist', 'artists', 'performer', '艺术家', '艺人', '表演者', '音乐人'],
  title: ['title', 'album', 'album title', 'release', '专辑', '专辑名', '名称', '标题'],
  year: ['year', '年份', '发行年份'],
  note: ['note', 'notes', 'comment', '备注'],
  url: ['url', 'douban_url', 'douban link', '豆瓣链接', '豆瓣URL', 'link'],
  edition: ['edition', 'version', '版本'],
};

export const inputIssue = (artist, title) =>
  !String(artist || '').trim() || !String(title || '').trim()
    ? '需补齐艺术家与专辑名'
    : String(artist).length > 2048 || String(title).length > 2048
      ? '艺术家或标题超过2048字符，请核对原文'
      : '';

export function parse(text, { format = 'auto', order = 'artist-first' } = {}) {
  text = String(text).replace(/^\uFEFF/, '');
  const out = [];
  const first = text.split(/\r?\n/).find(x => x.trim()) ?? '';
  const sep = first.includes('\t') ? '\t' : ',';
  const header = first
    .split(sep)
    .map(x => x.replace(/"/g, '').trim())
    .map(x => (x === '#' ? '#' : norm(x)));
  const idx = Object.fromEntries(
    Object.entries(heads).map(([k, v]) => [
      k,
      header.findIndex(h => h && v.some(a => (a === '#' ? '#' : norm(a)) === h)),
    ])
  );
  const hasHeader = idx.artist >= 0 && idx.title >= 0;
  const knownHeaders = header.filter(
    h => h && Object.values(heads).some(v => v.some(a => (a === '#' ? '#' : norm(a)) === h))
  );
  const suspectedHeader =
    knownHeaders.length >= 2 ||
    (knownHeaders.length >= 1 &&
      header.some(h => ['rank', 'artist', 'title', 'album', 'year', '排名', '艺术家', '专辑'].includes(h)));
  const headerIssues = [];
  if ((suspectedHeader || format === 'csv-header') && !hasHeader) {
    headerIssues.push('表头缺少艺术家或专辑列');
  }
  if (hasHeader) {
    const knownIgnored = new Set(['match state', 'write state']);
    for (const h of header) {
      if (!h || (!knownHeaders.includes(h) && !knownIgnored.has(h))) {
        headerIssues.push('未知或空表头：' + (h || '(空)'));
      }
    }
    for (const [k, v] of Object.entries(heads)) {
      const count = header.filter(h => h && v.some(a => (a === '#' ? '#' : norm(a)) === h)).length;
      if (count > 1) headerIssues.push('重复列：' + k);
    }
  }

  const make = (x, i) => ({
    key: `r${i + 1}`,
    rank: String(x.rank || i + 1),
    artist: String(x.artist || '').trim(),
    title: String(x.title || '').trim(),
    year: String(x.year || '').trim(),
    edition: String(x.edition || '').trim(),
    note: String(x.note || ''),
    url: String(x.url || '').trim(),
    raw: x.raw || '',
    parseIssue: inputIssue(x.artist, x.title),
    candidates: [],
    selected: null,
    searchState: 'pending',
  });

  const stripMd = s => {
    let x = String(s || '').trim();
    for (let i = 0; i < 2; i++) {
      const m = x.match(/^(?:\*\*([^*]+)\*\*|__([^_]+)__|\*([^*]+)\*)$/);
      if (!m) break;
      x = (m[1] ?? m[2] ?? m[3]).trim();
    }
    return x;
  };

  if (['csv', 'csv-header', 'csv-positional'].includes(format) || (format === 'auto' && (hasHeader || (suspectedHeader && first.includes(sep))))) {
    const all = csv(text, sep);
    const headerMode = format === 'csv-header' || (format !== 'csv-positional' && (hasHeader || suspectedHeader));
    for (const [i, r] of (headerMode ? all.slice(1) : all).entries()) {
      const x = { raw: r.join(sep) };
      if (headerMode) {
        for (const k in idx) x[k] = r[idx[k]] ?? '';
      } else if (/^\d+$/.test(r[0])) {
        [x.rank, x.artist, x.title, x.year, x.note, x.url] = r;
      } else {
        [x.artist, x.title, x.year, x.note, x.url] = r;
      }
      if (order === 'title-first' && !headerMode) [x.artist, x.title] = [x.title, x.artist];
      const item = make(x, i);
      const issues = headerMode ? [...headerIssues] : [];
      if (headerMode && r.length !== header.length) issues.push('第 ' + (i + 2) + ' 条 CSV 记录列数不符');
      if (!headerMode && r.length > (/^\d+$/.test(r[0]) ? 6 : 5)) issues.push('CSV 多余字段');
      item.sourceIssue = issues.join('；');
      if (item.year && !/^(?:19|20)\d{2}$/.test(item.year)) issues.push('年份无效');
      if (item.url && !subjectId(item.url)) issues.push('豆瓣链接无效');
      item.rawCells = [...r];
      item.parseIssue = [item.parseIssue, ...issues].filter(Boolean).join('；');
      out.push(item);
    }
    if (headerMode && !out.length && headerIssues.length) throw Error(headerIssues.join('；'));
  } else {
    const lines = text.split(/\r?\n/).filter(x => x.trim());
    const ranks = lines.map(x => x.trim().match(/^(?:#\s*)?(\d{1,4})(?:[.、)）:：]\s*|\s+)/)?.[1]);
    const contiguous = lines.length >= 2 && ranks.every((x, i) => x && Number(x) === i + Number(ranks[0]));
    for (const line of lines) {
      if (!line.trim()) continue;
      let s = line.trim();
      let rank = '';
      const m =
        s.match(/^\s*(?:#\s*(\d{1,4})(?:[.、)）:：]\s*|\s+)|(\d{1,4})[.、)）:：]\s*)/) ||
        (contiguous ? s.match(/^(\d{1,4})\s+/) : null);
      if (m) {
        rank = m[1] || m[2];
        s = s.slice(m[0].length);
      }
      s = s.replace(/^[-*•]\s+/, '');
      const n = s.split(/\s+\|\s+/);
      s = n.shift();
      let year = '';
      let edition = '';
      const y = s.match(/\s+[（(\[]((?:19|20)\d{2})(?:\s+([^）)\]]+))?[）)\]]$/);
      if (y) {
        year = y[1];
        edition = y[2] || '';
        s = s.slice(0, -y[0].length);
      }
      const separators = [/\s+[—–]\s+/, /\t/, /\s+-\s+/, /\s*[—–]\s*/, /[：:]\s+/];
      let parts = [s];
      for (const ssep of separators) {
        if (ssep.test(s)) {
          parts = s.split(ssep);
          break;
        }
      }
      let artist = '';
      let title = s;
      if (parts.length === 2) {
        [artist, title] = parts;
        if (order === 'title-first') [artist, title] = [title, artist];
      } else if (parts.length > 2 && order === 'artist-first' && parts.slice(2).every(x => versionTags(x) || mediumTags(x).length)) {
        [artist, title] = parts;
        edition = [...parts.slice(2), edition].filter(Boolean).join(' / ');
      }
      artist = stripMd(artist);
      title = stripMd(title);
      out.push(make({ rank, artist, title, year, edition, note: n.join(' | '), raw: line }, out.length));
    }
  }
  return out;
}

export function similarity(a, b) {
  a = norm(a);
  b = norm(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length > 2048 || b.length > 2048) return 0;
  const x = Array.from(a);
  const y = Array.from(b);
  let d = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const p = d;
    d = [i];
    for (let j = 1; j <= y.length; j++) {
      d[j] = Math.min(d[j - 1] + 1, p[j] + 1, p[j - 1] + (x[i - 1] !== y[j - 1]));
    }
  }
  return 1 - d[y.length] / Math.max(x.length, y.length);
}

const versions = [
  ['deluxe', /\bdeluxe\b|豪华|豪華/iu],
  ['remaster', /\bremaster(?:ed)?\b|重制|重製|再版/iu],
  ['live', /\blive\b|现场|現場|演唱会|演唱會/iu],
  ['anniversary', /\banniversary\b|周年|週年/iu],
  ['expanded', /\bexpanded\b|扩展|擴展/iu],
  ['remix', /\bremix(?:es|ed)?\b|混音/iu],
  ['reissue', /\breissue\b|复刻|復刻/iu],
  ['compilation', /\bcompilation\b|精选|精選|选集/iu],
  ['single', /\bsingle\b|单曲|單曲/iu],
  ['ep', /\bep\b/iu],
];

export const versionTags = s =>
  versions
    .filter(([, r]) => r.test(s))
    .map(([k]) => k)
    .sort()
    .join(',');

export const exactNorm = s =>
  String(s ?? '')
    .normalize('NFC')
    .replace(/[\u200B\uFEFF]/g, '')
    .replace(/[’‘`]/g, "'")
    .replace(/[‐‑–—]/g, '-')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');

const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const PURE_LATIN = /^[A-Za-z0-9'’.\- ]+$/;

function artistVariants(raw) {
  const base = exactNorm(raw);
  const out = new Set(base ? [base] : []);
  if (!base || /(?:^|\s)(?:&|and|feat\.?|ft\.?|×|\+)(?:\s|$)|[,，]/i.test(raw)) return [...out];
  const text = String(raw ?? '').trim().replace(/\s+/g, ' ');
  const slashParts = text.split(/\s*\/\s*/).filter(Boolean);
  if (slashParts.length === 2) {
    const [a, b] = slashParts;
    if ((CJK_CHAR.test(a) && PURE_LATIN.test(b) && b.replace(/[^A-Za-z]/g, '').length >= 3) ||
        (CJK_CHAR.test(b) && PURE_LATIN.test(a) && a.replace(/[^A-Za-z]/g, '').length >= 3)) {
      out.add(exactNorm(a));
      out.add(exactNorm(b));
    }
  }
  const cjkThenLatin = text.match(/^([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}·・A-Za-z0-9]+)\s+([A-Za-z][A-Za-z0-9'’.\- ]{2,})$/u);
  if (cjkThenLatin && CJK_CHAR.test(cjkThenLatin[1])) {
    out.add(exactNorm(cjkThenLatin[1]));
    out.add(exactNorm(cjkThenLatin[2]));
  }
  const latinThenCjk = text.match(/^([A-Za-z][A-Za-z0-9'’.\- ]{2,})\s+([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}·・]{2,})$/u);
  if (latinThenCjk) {
    out.add(exactNorm(latinThenCjk[1]));
    out.add(exactNorm(latinThenCjk[2]));
  }
  return [...out];
}

export function aliasEqual(a, b, aliases = {}) {
  const varsA = artistVariants(a);
  const varsB = artistVariants(b);
  if (!varsA.length || !varsB.length) return false;
  if (varsA.some(x => varsB.includes(x))) return true;
  const groups = [...Object.entries(BUILTIN_ALIASES), ...Object.entries(aliases || {})];
  return groups.some(([k, v]) => {
    const group = new Set([k, ...(Array.isArray(v) ? v : [])].map(exactNorm));
    return varsA.some(x => group.has(x)) && varsB.some(y => group.has(y));
  });
}

// Broad identity cues influence review ordering only, never automatic selection.
const titleCore = s => exactNorm(s).replace(/\s*\([^()]+\)\s*$/, '').split(/[:：]/)[0].trim();

const relatedArtist = (x, y) => {
  x = exactNorm(x);
  y = exactNorm(y);
  return (
    x === y ||
    [[x, y], [y, x]].some(([a, b]) => b.length >= 4 && [' & ', ' and ', ' / '].some(sep => a.startsWith(b + sep)))
  );
};

const mediumPatterns = [
  ['vinyl', /\b(?:vinyl|lp)\b|黑[胶膠]/iu],
  ['digital', /\bdigital\b|数[字位]|數[字位]/iu],
  ['cassette', /\bcassette\b|[磁卡]带|磁帶/iu],
  ['cd', /\bcd\b|光盘|光碟/iu],
  ['sacd', /\bsacd\b/iu],
  ['dvd', /\bdvd\b/iu],
];

export const mediumTags = s => mediumPatterns.filter(([, re]) => re.test(String(s || ''))).map(([k]) => k);

const prohibitedType = /单曲|單曲|视频|視頻|选集|選集|精选|精選|现场|現場|演唱会|演唱會|\b(?:single|ep|video|compilation|live)\b/i;

// One hard gate shared by ordinary and popularity selection; ranking is separate.
export function isSafeAutoIdentity(
  row,
  c,
  { titleExact, artistExact, versionConflict, yearConflict, unknownYear, albumTypeKnown },
  { allowTruncated = false } = {}
) {
  return !!(
    titleExact &&
    artistExact &&
    !versionConflict &&
    !yearConflict &&
    !unknownYear &&
    c.edition &&
    albumTypeKnown &&
    !prohibitedType.test(c.albumType || '') &&
    !c.editionWarning &&
    !row.url &&
    !row.parseIssue &&
    (allowTruncated || !c.retrievalTruncated) &&
    !c.groupConflict &&
    ['detail', 'public-fixture'].includes(c.source)
  );
}

export function score(row, c, aliases = {}) {
  const titleExact = [c.title, ...(c.titleAliases || [])].some(t => exactNorm(t) && exactNorm(t) === exactNorm(row.title));
  const artistExact = [c.artist, ...(c.artistAliases || [])].some(a => aliasEqual(row.artist, a, aliases));
  const t = titleExact ? 1 : Math.max(0, ...[c.title, ...(c.titleAliases || [])].map(s => similarity(row.title, s)));
  const a = artistExact ? 1 : similarity(row.artist, c.artist);
  const inputV = versionTags(`${row.title} ${row.edition}`);
  const candidateV = versionTags(`${c.title} ${c.edition || ''}`);
  const requestedMedium = mediumTags(row.edition);
  const mediumConflict = requestedMedium.some(m => !mediumTags(c.edition).includes(m));
  const versionConflict = inputV !== candidateV || mediumConflict;
  const yearConflict = !!(row.year && c.year && row.year !== c.year);
  const unknownYear = !/^(?:19|20)\d{2}$/.test(String(c.year || ''));
  const albumTypeKnown = c.source !== 'detail' || !!c.albumType;
  const editionWarning = !!c.editionWarning;
  const reasons = [];
  if (!titleExact) reasons.push('标题非精确');
  if (!artistExact) reasons.push('艺术家非精确');
  if (versionConflict) reasons.push('版本标记不一致');
  if (yearConflict) reasons.push('年份不同');
  if (unknownYear) reasons.push('候选年份未知');
  if (!c.edition || !albumTypeKnown) reasons.push('候选版本信息缺失');
  if (editionWarning) reasons.push('简介或曲目提示可能存在不同版本');
  if (row.url) reasons.push('指定链接需人工确认');
  if (c.retrievalTruncated) reasons.push('候选截断：请人工审核');
  if (c.source !== 'detail' && c.source !== 'public-fixture') reasons.push('未核对详情');

  const scoreValue = Math.max(0, Math.round(100 * (0.55 * t + 0.45 * a) - (versionConflict ? 30 : 0) - (yearConflict ? 20 : 0)));
  const baseA = titleCore(row.title);
  const baseB = titleCore(c.title);
  const reviewHint = baseA.length >= 4 && baseA === baseB && (artistExact || relatedArtist(row.artist, c.artist));
  const flags = { titleExact, artistExact, versionConflict, yearConflict, unknownYear, albumTypeKnown };
  return {
    ...c,
    score: scoreValue,
    rankScore: Math.max(scoreValue, reviewHint ? 85 : 0),
    eligible: isSafeAutoIdentity(row, c, flags),
    groupEligible: isSafeAutoIdentity(row, c, flags, { allowTruncated: true }),
    reasons,
  };
}

export function match(row, candidates, aliases = {}) {
  const seen = new Set();
  const pop = c => c.groupRatingCount ?? c.ratingCount ?? -1;
  const sorted = candidates
    .filter(c => c.id && subjectId(c.url) === c.id && !seen.has(c.id) && seen.add(c.id))
    .map(c => score(row, c, aliases))
    .sort((a, b) => b.rankScore - a.rankScore || b.score - a.score || pop(b) - pop(a));
  const [best, next] = sorted;
  const requiresReview = !/^(?:19|20)\d{2}$/.test(String(row.year || '')) || !!String(row.edition || '').trim();
  const canonical = requiresReview ? null : canonicalPick(row, sorted, exactNorm, aliasEqual, aliases);
  if (canonical) {
    return {
      candidates: [sorted.find(c => c.id === canonical.id), ...sorted.filter(c => c.id !== canonical.id)],
      selected: canonical.id,
      searchState: 'preselected',
      recommendation: canonical.reason,
    };
  }
  const auto = !!(
    !requiresReview &&
    best?.eligible &&
    !sorted.some(c => c.groupConflict || (c.versionGroup && c.rankScore >= 70)) &&
    best.score >= 98 &&
    (!next || best.score - next.rankScore >= 12) &&
    !row.parseIssue
  );
  return {
    candidates: sorted,
    selected: auto ? best.id : null,
    searchState: auto ? 'preselected' : sorted.length ? 'review' : 'no-result',
    recommendation: auto
      ? '身份与版本精确匹配'
      : requiresReview
        ? '缺少年份或含显式版本要求：请人工确认'
        : '',
  };
}

// Freeze metadata as observed/approved, not popularity or changing cover information.
// Missing/ambiguous identity cannot be used to authorize a live write.
export function freezeIdentity(c, { allowFixture = false } = {}) {
  if (!c || !c.title || !c.artist || !(['detail', 'version-summary', 'historical-approved'].includes(c.source) || (allowFixture && c.source === 'public-fixture'))) {
    return null;
  }
  return {
    title: c.title,
    artist: c.artist,
    year: c.year || '',
    albumType: c.albumType || '',
    edition: c.source !== 'version-summary' ? c.edition || '' : '',
    editionWarning: c.source !== 'version-summary' ? !!c.editionWarning : null,
    versionGroup: c.versionGroup || null,
    source: c.source,
  };
}

const identityError = message => Object.assign(Error(message), { identityStop: true });

export function assertIdentity(item, current) {
  const x = item.identity;
  if (!x || !x.title || !x.artist || !['detail', 'version-summary', 'historical-approved'].includes(x.source)) {
    throw identityError('缺少审核时的身份快照；请重新审核后建立新版计划');
  }
  if (!current || current.id !== item.id || subjectId(current.url) !== item.id || current.source !== 'detail') {
    throw identityError('写入前无法核实目标详情');
  }
  for (const k of ['title', 'artist', 'year', 'albumType', 'edition']) {
    if (x[k] && exactNorm(x[k]) !== exactNorm(current[k])) {
      throw identityError('写入前条目资料变化（' + k + '）；请复核，尚未提交');
    }
  }
  if (x.versionGroup !== (current.versionGroup || null)) {
    throw identityError('写入前版本分组变化；请复核，尚未提交');
  }
  if (x.source === 'version-summary' && (current.editionWarning || versionTags(current.edition) || prohibitedType.test(current.albumType || ''))) {
    throw identityError('版本摘要出现新增关键发行信息；请重新审核，尚未提交');
  }
  if (x.editionWarning !== null && x.editionWarning !== !!current.editionWarning) {
    throw identityError('写入前版本警告变化；请复核，尚未提交');
  }
}

export function csvSpreadsheetCell(s) {
  return (
    '"' +
    String(s ?? '')
      .replace(/^(?:[\s\u0000-\u001f\u007f\uFEFF]*[=+\-@]|[\t\r])/u, "'$&")
      .replace(/"/g, '""') +
    '"'
  );
}

export function noteFor(row, { commentStyle = 'rank' } = {}) {
  const extra = String(row.note || '').trim();
  if (commentStyle === 'full') return `#${row.rank} | ${row.artist} — ${row.title}${extra ? '\n' + extra : ''}`;
  if (commentStyle === 'note-only') return extra;
  const joiner = extra.includes('\n') ? '\n' : ' | ';
  return `#${row.rank}${extra ? joiner + extra : ''}`;
}

export function buildQueue(rows, { mergeDuplicates = false, commentStyle = 'rank' } = {}) {
  const byId = new Map();
  for (const r of rows) {
    if (!r.selected) continue;
    const c = r.candidates.find(c => c.id === r.selected && subjectId(c.url) === c.id);
    if (!c || r.parseIssue) continue;
    if (!byId.has(c.id)) {
      byId.set(c.id, {
        id: c.id,
        url: c.url,
        title: r.title,
        artist: r.artist,
        matchedTitle: c.title,
        matchedArtist: c.artist,
        rank: r.rank,
        note: noteFor(r, { commentStyle }),
        identity: freezeIdentity(c),
        rows: [r.key],
        state: 'pending',
        attempts: 0,
      });
    } else {
      if (!mergeDuplicates) throw Error(`多个输入行映射到 ${c.id}；需明确处理重复冲突`);
      const q = byId.get(c.id);
      q.rows.push(r.key);
      const extra = noteFor(r, { commentStyle });
      if (extra) q.note = (q.note ? q.note + '\n' : '') + extra;
    }
  }
  return [...byId.values()];
}

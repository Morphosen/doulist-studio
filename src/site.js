import { SilentGate } from './silent.js';
import { subjectId, subjectUrl, listUrl, musicSearchUrl, assertIdentity, exactNorm, artistRelation, foldLatin,
  retrievalScore, hasMaterialRival, match } from './core.js';

export const wait = ms => new Promise(r => setTimeout(r, ms));

// Executed in the isolated world of a normal browser tab. No credentials are extracted.
// This function must remain self-contained for chrome.scripting.executeScript.
export function inspectPage(op, args = {}) {
  const trim = s => String(s ?? '').trim();
  const q = (s, p = document) => p.querySelector(s);
  const qa = (s, p = document) => [...p.querySelectorAll(s)];
  const visible = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';

  const idOf = u => {
    try {
      let x = new URL(u, location.href);
      if (x.hostname === 'www.douban.com' && x.pathname === '/link2/') {
        x = new URL(x.searchParams.get('url'));
      }
      return x.origin === 'https://music.douban.com'
        ? x.pathname.match(/^\/subject\/(\d+)\/?$/)?.[1] ?? null
        : null;
    } catch {
      return null;
    }
  };

  const diagInfo = (extra = {}) => {
    try {
      const navShapes = [
        ...new Set(
          qa('#db-global-nav a[href]')
            .map(a => {
              try {
                const u = new URL(a.href, location.href);
                const p = u.pathname.replace(/^(\/people\/)[^/]+/, '$1<id>');
                return `${u.hostname}${p}`;
              } catch {
                return '';
              }
            })
            .filter(Boolean)
        ),
      ].slice(0, 12);
      return {
        op,
        host: location.hostname,
        path: location.pathname.replace(/^(\/people\/)[^/]+/, '$1<id>'),
        navShapes,
        ...extra,
      };
    } catch {
      return { op };
    }
  };

  const fail = (msg, code = 'structure', diag = null) => (diag ? { error: msg, code, diag } : { error: msg, code });
  const queryNorm = s => String(s ?? '').trim().replace(/\s+/g, ' ');
  const count = s => {
    const t = trim(s).replace(/[,，]/g, '');
    return /^\d+$/.test(t) && Number.isSafeInteger(Number(t)) ? Number(t) : null;
  };
  const rating = (text, n = count(trim(text).match(/([\d,，]+)\s*人\s*评价/)?.[1])) => ({
    ratingCount: n,
    ratingState: n !== null ? 'exact' : /暂无评分|评价人数不足|无人评价/.test(text || '') ? 'low-or-none' : 'missing',
  });
  const groupOf = u => {
    try {
      const x = new URL(u, location.href);
      return x.origin === 'https://music.douban.com' && /^\/albums\/\d+\/?$/.test(x.pathname)
        ? x.origin + x.pathname.replace(/\/$/, '')
        : null;
    } catch {
      return null;
    }
  };
  const coverOf = u => {
    try {
      const x = new URL(u, location.href);
      return x.protocol === 'https:' && /^(?:img\d*|pic\d*)\.doubanio\.com$/.test(x.hostname) ? x.href : null;
    } catch {
      return null;
    }
  };
  const markCount = (root, label) => {
    const a = qa('a', root)
      .map(e => trim(e.textContent).match(new RegExp('^([\\d,，]+)\\s*人\\s*' + label + '$'))?.[1])
      .filter(Boolean);
    return a.length === 1 ? count(a[0]) : null;
  };

  const authInfo = () => {
    const nav = q('#db-global-nav');
    const loginShown = !!nav && qa('.nav-login,a[href*="accounts.douban.com/passport/login"]', nav).some(visible);
    const users = [
      ...new Set(
        qa('#db-global-nav .top-nav-info a[href],#db-global-nav .nav-user-account a[href]')
          .map(a => {
            try {
              const u = new URL(a.href, location.href);
              return u.origin === 'https://www.douban.com' ? u.pathname.match(/^\/people\/([^/]+)\/?$/)?.[1] : null;
            } catch {
              return null;
            }
          })
          .filter(Boolean)
      ),
    ];
    const explicitId = users.length === 1 ? users[0] : null;
    const acctEl = q('#db-global-nav .nav-user-account .bn-more,#db-global-nav .nav-user-account > a');
    const rawLabel = trim(acctEl?.textContent);
    const accountLabel = rawLabel ? rawLabel.replace(/\s*的[账帐]号\s*$/, '').trim() || null : null;
    const hasAccountLink =
      !!nav &&
      qa('a[href]', nav).some(a => {
        try {
          const u = new URL(a.href, location.href);
          return (
            (u.origin === 'https://www.douban.com' && /^\/mine\/?$/.test(u.pathname)) ||
            (u.hostname === 'accounts.douban.com' && /setting/.test(u.pathname)) ||
            /logout/.test(u.pathname)
          );
        } catch {
          return false;
        }
      });
    const loggedIn = !!explicitId || (!loginShown && (!!q('#db-global-nav .nav-user-account') || hasAccountLink));
    return { explicitId, loggedIn, accountLabel };
  };

  const ownerMatches = auth =>
    !!args.owner &&
    (auth.explicitId
      ? auth.explicitId === args.owner
      : auth.loggedIn && (!args.ownerLabel || !auth.accountLabel || auth.accountLabel === args.ownerLabel));

  const responseStatus = globalThis.performance?.getEntriesByType?.('navigation')?.[0]?.responseStatus;
  const waiting = () => ({ waiting: true, responseStatus });
  if (
    responseStatus === 403 ||
    responseStatus === 429 ||
    /captcha|verify/i.test(location.pathname) ||
    qa('input[name*=captcha],#captcha_image,iframe[src*=captcha]').some(visible) ||
    /^(访问异常|安全验证|禁止访问|403 Forbidden|Too Many Requests)/i.test(document.title)
  ) {
    return fail('访问限制或验证码：请停止自动访问', 'restricted', diagInfo({ responseStatus }));
  }
  if (/login/i.test(location.pathname) || /^(登录豆瓣|豆瓣登录)/.test(document.title) || location.hostname === 'accounts.douban.com') {
    return fail('需要登录豆瓣，请正常登录后手动恢复', 'login', diagInfo({ title: trim(document.title).slice(0, 40) }));
  }
  if (!['music.douban.com', 'search.douban.com', 'www.douban.com'].includes(location.hostname)) {
    return fail('未知页面来源', 'structure', diagInfo());
  }
  if (Number.isInteger(responseStatus) && responseStatus >= 400) {
    return fail('HTTP ' + responseStatus + '：停止自动访问', 'structure', diagInfo({ responseStatus }));
  }

  if (op === 'whoami') {
    const m = location.origin === 'https://www.douban.com' ? location.pathname.match(/^\/people\/([^/]+)\/?$/) : null;
    const auth = authInfo();
    if (!m || !auth.loggedIn) {
      return fail('未识别登录账户，请先登录豆瓣', 'login', diagInfo({ loggedIn: auth.loggedIn }));
    }
    return { owner: m[1], accountLabel: auth.accountLabel, loggedIn: true };
  }

  if (op === 'search') {
    if (
      location.hostname !== 'search.douban.com' ||
      !location.pathname.includes('/music/subject_search') ||
      (args.query && queryNorm(new URL(location.href).searchParams.get('search_text')) !== queryNorm(args.query))
    ) {
      return fail('搜索页发生意外跳转', 'structure', diagInfo());
    }
    const cards = qa('.item-root,.result,.search-result .item,.subject-item');
    const ids = new Set();
    const cardList = [];
    for (const card of cards) {
      let cardId = null;
      let linkText = '';
      for (const a of qa('a[href]', card)) {
        const id = idOf(a.href);
        if (id) {
          if (!cardId) cardId = id;
          if (!linkText && trim(a.textContent)) linkText = trim(a.textContent);
        }
      }
      if (!cardId || ids.has(cardId)) continue;
      ids.add(cardId);
      const titleNode = q('.title a, a.title-text, h3 a', card);
      const metaNode = q('.meta.abstract, .abstract', card) || q('.info, .pl', card);
      const rawCardText = trim(card.innerText || card.textContent);
      cardList.push({
        id: cardId,
        title: trim(titleNode?.textContent) || linkText,
        meta: trim(metaNode?.textContent),
        ...rating(rawCardText),
      });
    }
    if (ids.size) {
      const list = [...ids];
      const truncated = list.length > 60 || !!q('.paginator .next a[href],.pagination .next a[href]');
      return { ids: list.slice(0, 60), cards: cardList.slice(0, 60), truncated };
    }
    if (/没有找到|没有相关|无搜索结果|暂无搜索结果/.test(q('#content,#root')?.innerText || '')) {
      return { ids: [], empty: true };
    }
    return waiting();
  }

  if (op === 'versions') {
    if (groupOf(location.href) !== args.group) {
      return fail('版本页发生意外跳转', 'structure', diagInfo());
    }
    const root = q('#content');
    const heading = q('h1', root || document);
    if (!root || !heading || !/的全部版本/.test(heading.textContent)) return waiting();
    const listRoot = q('.article', root) || root;
    const byId = new Map();
    let ambiguous = false;
    for (const a of qa('a[href]', listRoot)) {
      const id = idOf(a.href);
      if (!id || !trim(a.textContent) || byId.has(id)) continue;
      // Discover a self-contained record, never attribute a neighboring item's count.
      let card = a.parentElement;
      let meta = '';
      let evidence = rating('');
      let record = null;
      while (card && card !== listRoot) {
        const cardIds = new Set(qa('a[href]', card).map(x => idOf(x.href)).filter(Boolean));
        if (cardIds.size !== 1 || !cardIds.has(id)) break;
        const t = trim(card.innerText || card.textContent);
        const line = t
          .split(/\n/)
          .map(trim)
          .find(x => x.split(/\s+\/\s+/).some((part, i) => i > 0 && /^(?:19|20)\d{2}/.test(part)));
        if (line) {
          meta = line;
          evidence = rating(t);
          record = card;
          if (evidence.ratingState !== 'missing') break;
        }
        card = card.parentElement;
      }
      if (!record) {
        ambiguous = true;
        continue;
      }
      card = record;
      const parts = meta.split(/\s+\/\s+/);
      const titleParts = trim(a.textContent).split(/\s+\/\s+/);
      const title = titleParts.shift();
      const dateIdx = parts.findIndex((part, i) => i > 0 && /^(?:19|20)\d{2}/.test(part));
      const artist = parts.slice(0, dateIdx).join(' / ');
      const year = parts[dateIdx]?.slice(0, 4) || '';
      if (!title || !artist || !year) {
        ambiguous = true;
        continue;
      }
      let coverEl = q('img', card);
      if (
        !coverEl &&
        card?.parentElement &&
        new Set(qa('a[href]', card.parentElement).map(x => idOf(x.href)).filter(Boolean)).size === 1
      ) {
        coverEl = q('img', card.parentElement);
      }
      byId.set(id, {
        id,
        url: `https://music.douban.com/subject/${id}/`,
        title,
        titleAliases: titleParts,
        artist,
        year,
        albumType: parts[dateIdx + 1] || '',
        edition: parts.slice(dateIdx + 1).join(' / '),
        ...evidence,
        groupRatingCount: evidence.ratingCount,
        versionGroup: args.group,
        source: 'version-summary',
        coverUrl: coverOf(coverEl?.src),
      });
    }
    const allIds = new Set(qa('a[href]', listRoot).map(a => idOf(a.href)).filter(Boolean));
    const complete =
      !ambiguous &&
      byId.size === allIds.size &&
      byId.has(args.seed) &&
      byId.size >= 2 &&
      !q('.paginator .next a[href],.pagination .next a[href]', root) &&
      byId.size <= 40;
    if (!byId.size) return fail('无法识别版本列表结构', 'structure', diagInfo({ allIdCount: allIds.size }));
    return {
      items: [...byId.values()].slice(0, 40).map(x => ({ ...x, groupComplete: complete })),
      complete,
    };
  }

  if (op === 'detail') {
    if (idOf(location.href) !== args.id) {
      return fail('条目页面 ID 与请求不一致', 'structure', diagInfo());
    }
    const info = q('#info');
    const h = q('#wrapper h1,#content h1,h1');
    if (!info || !h) return waiting();
    const fields = {};
    const artistCredits = [];
    let key = '';
    // Walk DOM in order so nested <span><span class="pl">表演者: <a>...</a></span></span> without <br> never leaks or drops keys.
    const walk = node => {
      if (node.nodeType === 1) {
        if (node.nodeName === 'BR') {
          key = '';
          return;
        }
        if (node.matches('.pl')) {
          const raw = trim(node.textContent);
          const m = raw.match(/^([^:：\n]{1,32})[:：]([\s\S]*)$/);
          if (!node.querySelector('.pl')) {
            if (m) {
              key = trim(m[1]);
              fields[key] = (fields[key] ? fields[key] + ' ' : '') + trim(m[2]);
              if (key === '表演者') {
                artistCredits.push(...qa('a[href]', node).map(a => trim(a.textContent)).filter(Boolean));
              }
              return;
            }
            key = raw.replace(/[:：]$/, '');
            fields[key] ??= '';
            return;
          }
        }
        if (key === '表演者' && node.nodeName === 'A' && node.getAttribute('href') !== null) {
          const credit = trim(node.textContent);
          if (credit) artistCredits.push(credit);
        }
        for (const child of node.childNodes) walk(child);
        return;
      }
      if (node.nodeType === 3 && key) fields[key] += node.textContent || '';
    };
    for (const node of info.childNodes) walk(node);
    const clean = k => trim(fields[k]).replace(/^[:：]\s*/, '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    const title = trim(h.textContent);
    const artist = clean('表演者');
    if (!title || !artist) {
      return fail(
        '音乐详情缺少标题或表演者',
        'structure',
        diagInfo({
          hasTitle: !!title,
          hasArtist: !!artist,
          infoPlKeys: qa('.pl', info).map(e => trim(e.textContent).split(/[:：]/)[0].slice(0, 20)).slice(0, 15),
        })
      );
    }
    const ratingCount =
      count(q('#interest_sectl .rating_people span,.rating_people span[property="v:votes"],span[property="v:votes"]')?.textContent) ??
      count(trim(q('.rating_people')?.textContent).match(/^([\d,，]+)\s*人评价$/)?.[1]);
    const groups = [
      ...new Set(
        [...qa('a[href]', info), ...qa('a[href]', q('#interest_sectl') || info)]
          .map(a => groupOf(a.href))
          .filter(Boolean)
      ),
    ];
    const versionGroup = groups.length === 1 ? groups[0] : null;
    const marks = q('#interest_sectl');
    const release = clean('发行时间');
    const fullDate = release.match(/^((?:19|20)\d{2})-(\d{1,2})-(\d{1,2})$/);
    let releaseDate = '';
    if (fullDate) {
      const [, y, m, d] = fullDate;
      const iso = [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-');
      const parsed = new Date(iso + 'T00:00:00Z');
      if (Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(iso)) releaseDate = iso;
    }

    // Use the numbered track rows and omit disc captions. A partial or ambiguous list is unknown.
    const trackBlock = q('.track-list') || q('#tracklist');
    const trackLists = trackBlock ? qa('.track-items', trackBlock) : [];
    const trackTitles = [];
    let completeTracks = trackLists.length === 1 && !qa('a, button', trackBlock).some(node =>
      /展开|显示全部|更多曲目|\b(?:show|view)\s+(?:all|more)\b/i.test(trim(node.textContent)));
    if (completeTracks) {
      for (const node of qa('li', trackLists[0])) {
        const trackTitle = trim(node.textContent);
        const order = trim(node.getAttribute('data-track-order'));
        if (!order && /^(?:(?:disc|disk|cd)\s*\d+\b|第\s*\d+\s*[碟盘盤]|side\s+[a-z\d]\s*[:：]?$)/i.test(trackTitle)) continue;
        if (!trackTitle || Number(order.match(/^(\d+)\.?$/)?.[1]) !== trackTitles.length + 1) {
          completeTracks = false;
          break;
        }
        trackTitles.push(trackTitle);
      }
    }
    return {
      ...rating(q('#interest_sectl')?.textContent || q('.rating_wrap,.rating_self,.rating_none')?.textContent, ratingCount),
      listenedCount: marks ? markCount(marks, '听过') : null,
      listeningCount: marks ? markCount(marks, '在听') : null,
      wishCount: marks ? markCount(marks, '想听') : null,
      coverUrl: coverOf(q('#mainpic img')?.src),
      versionGroup,
      id: args.id,
      url: `https://music.douban.com/subject/${args.id}/`,
      title,
      artist,
      artistCredits,
      titleAliases: clean('又名').split(/\s+\/\s+/).filter(Boolean),
      year: release.match(/(?:19|20)\d{2}/)?.[0] || '',
      releaseDate,
      publisher: clean('出版者'),
      trackListState: !trackBlock ? 'absent' : completeTracks && trackTitles.length ? 'complete' : 'unreadable',
      trackTitles: completeTracks && trackTitles.length ? trackTitles : null,
      edition: [clean('专辑类型'), clean('介质')].filter(Boolean).join(' / '),
      source: 'detail',
      albumType: clean('专辑类型'),
      editionWarning:
        /\b(?:deluxe edition|remaster(?:ed)? edition|anniversary edition|bonus track)\b|豪华版|豪華版|重制版|重製版|加收曲目/i.test(
          [q('#link-report')?.textContent, q('#tracklist')?.textContent, q('.track-list')?.textContent]
            .filter(Boolean)
            .join(' ')
        ),
    };
  }

  if (op === 'list') {
    if (location.hostname !== 'www.douban.com' || location.pathname.replace(/\/$/, '') !== `/doulist/${args.target}`) {
      return fail('豆列页面发生意外跳转', 'structure', diagInfo());
    }
    const content = q('#content');
    const h = q('#content h1');
    if (!content || !h) return { waiting: true };
    const items = qa('.doulist-item', content);
    const canonical = a => {
      try {
        const u = new URL(a.href);
        return ['https://music.douban.com', 'https://movie.douban.com', 'https://book.douban.com'].includes(u.origin) &&
          /^\/subject\/\d+\/?$/.test(u.pathname)
          ? u.origin + u.pathname.replace(/\/$/, '')
          : null;
      } catch {
        return null;
      }
    };
    const rowKeys = items.map(i => {
      const keys = [...new Set(qa('.title a[href]', i).map(canonical).filter(Boolean))];
      return keys.length === 1 ? keys[0] : null;
    });
    const ids = rowKeys.map(idOf).filter(Boolean);
    const notes = {};
    items.forEach((item, idx) => {
      const id = idOf(rowKeys[idx]);
      if (!id) return;
      const commentEl = q('.ft .comment-item blockquote.comment, .ft blockquote.comment, blockquote.comment', item);
      if (commentEl) {
        let rawComment = String(commentEl.textContent ?? '');
        const label = q('span', commentEl);
        if (label && /^\s*评语\s*[:：]\s*$/.test(label.textContent || '')) {
          const labelPos = rawComment.indexOf(label.textContent);
          rawComment = rawComment.slice(labelPos + label.textContent.length);
        } else {
          rawComment = rawComment.replace(/^\s*评语\s*[:：]\s*/, '');
        }
        notes[id] = rawComment.replace(/\r\n/g, '\n').trim();
      } else if (q('.ft', item)) {
        notes[id] = '';
      }
    });

    // Only use the native paginator. Unknown layout never becomes a proof of absence.
    const next = q('.paginator .next a[href]', content);
    const countText = trim(q('.paginator .count', content)?.textContent);
    const allCounts = [
      ...new Set(
        qa('a,span', content)
          .map(e => trim(e.textContent).match(/^全部\s*[（(]\s*(\d+)\s*[）)]$/)?.[1])
          .filter(Boolean)
      ),
    ];
    const totalCount =
      allCounts.length === 1
        ? allCounts[0]
        : allCounts.length > 1
          ? null
          : countText.match(/(?:共\s*)?(\d+)\s*(?:条|个)/)?.[1] || countText.match(/\/\s*(\d+)/)?.[1] || null;

    const emptyRe = /^(?:还没有内容|这个豆列还没有内容|这个豆列还没有条目|豆列还没有条目|暂无条目|还没有添加任何条目)[。！!\s]*$/;
    const emptyNode =
      q('.article .empty,.article .empty-list,.article .no-item,.article .no-content,.article .doulist-empty', content) ||
      qa('.article p,.article div,.article span', content).find(e => !e.children.length && emptyRe.test(trim(e.textContent)));
    const empty = emptyRe.test(trim(emptyNode?.textContent));
    const recognizable = items.length > 0 && rowKeys.every(Boolean) && new Set(rowKeys).size === rowKeys.length;
    const alternative = qa('a[href]', content).some(a => {
      try {
        const u = new URL(a.href, location.href);
        const txt = trim(a.textContent);
        return (
          u.origin === location.origin &&
          u.pathname.replace(/\/$/, '') === location.pathname.replace(/\/$/, '') &&
          ((/^(?:按编辑顺序查看|按编辑顺序|编辑顺序|按默认顺序|默认排序|最早)$/.test(txt) &&
            u.searchParams.get('sort') !== 'time') ||
            u.searchParams.get('sort') === 'seq')
        );
      } catch {
        return false;
      }
    });

    const itemTimes = items.map(i => {
      const txt = trim(q('time.time,.actions time,time', i)?.textContent);
      const m = txt.match(/^(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?)$/);
      return m ? Date.parse(m[1].replace(' ', 'T') + '+08:00') : NaN;
    });
    const timestampsDescending =
      items.length >= 2 && itemTimes.every(Number.isFinite) && itemTimes.every((t, idx) => idx === 0 || itemTimes[idx - 1] >= t);
    const chronological =
      new URL(location.href).searchParams.get('sort') === 'time' &&
      (alternative ||
        timestampsDescending ||
        (!next &&
          items.length <= 1 &&
          ((totalCount !== null && Number(totalCount) === items.length) || (empty && items.length === 0))));
    const musicRows = rowKeys.every(k => !!idOf(k));
    const auth = authInfo();
    let pageOwner = auth.explicitId;

    if (!pageOwner && auth.loggedIn && auth.accountLabel) {
      const creatorLinks = qa('#doulist-info .meta a[href],#doulist-info a[href]', content)
        .map(a => {
          try {
            const u = new URL(a.href, location.href);
            const m = u.origin === 'https://www.douban.com' ? u.pathname.match(/^\/people\/([^/]+)\/?$/) : null;
            const label = trim(a.textContent || q('img', a)?.getAttribute('alt') || '');
            return m ? { id: m[1], label } : null;
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      const uniqueCreators = [...new Set(creatorLinks.map(x => x.id))];
      const hasOwnerEdit =
        qa('a[href]', content).some(a => {
          try {
            const u = new URL(a.href, location.href);
            return (
              u.origin === 'https://www.douban.com' &&
              new RegExp(`^/doulist/${args.target}/(?:edit|order|delete|manage)/?$`).test(u.pathname)
            );
          } catch {
            return false;
          }
        }) ||
        (qa('a,button', content).some(e => visible(e) && trim(e.textContent) === '修改') &&
          qa('a,button', content).some(e => visible(e) && trim(e.textContent) === '删除'));
      if (
        uniqueCreators.length === 1 &&
        hasOwnerEdit &&
        creatorLinks.some(x => x.id === uniqueCreators[0] && x.label === auth.accountLabel)
      ) {
        pageOwner = uniqueCreators[0];
      }
    }

    const listDiag =
      (!recognizable && !empty) || !chronological || !musicRows || (!pageOwner && !auth.loggedIn)
        ? diagInfo({
            loggedIn: auth.loggedIn,
            hasAcct: !!auth.accountLabel,
            rows: items.length,
            chronological,
            alternative,
            timestampsDescending,
            musicRows,
            emptyCandidates: qa('.article [class*="empty"],.article [class*="no-"],.article p,.article div', content)
              .filter(e => !e.children.length && trim(e.textContent))
              .slice(0, 6)
              .map(e => ({ cls: e.className, text: trim(e.textContent).slice(0, 30) })),
            sortLinks: qa('a[href*="sort"],a[href*="order"]', content)
              .slice(0, 8)
              .map(a => ({ text: trim(a.textContent).slice(0, 20), href: a.getAttribute('href')?.slice(0, 40) || '' })),
          })
        : undefined;

    return {
      chronological,
      musicRows,
      ids,
      rowKeys,
      notes,
      rows: items.length,
      recognized: recognizable,
      empty,
      count: totalCount === null ? null : Number(totalCount),
      next: next?.href || null,
      title: trim(h.textContent),
      owner: pageOwner,
      loggedIn: auth.loggedIn,
      accountLabel: auth.accountLabel,
      ...(listDiag ? { diag: listDiag } : {}),
    };
  }

  if (op === 'receipt') {
    if (idOf(location.href) !== args.id) return fail('提交后页面变化', 'structure', diagInfo());
    const forms = qa('[id^="dui-dialog"],.dui-dialog').filter(visible);
    const errors = [
      ...new Set(
        forms.flatMap(f =>
          qa('.error,.error-msg,.error-message,[role="alert"]', f)
            .filter(visible)
            .map(e => trim(e.textContent))
            .filter(Boolean)
        )
      ),
    ];
    return { errors };
  }

  if (op === 'open-dialog') {
    const auth = authInfo();
    if (!ownerMatches(auth)) {
      return fail(
        '音乐页登录账户无法核实或发生变化',
        'structure',
        diagInfo({ explicitId: !!auth.explicitId, loggedIn: auth.loggedIn, hasAcct: !!auth.accountLabel })
      );
    }
    if (idOf(location.href) !== args.id) return fail('当前不是目标音乐条目', 'structure', diagInfo());
    const buttons = qa('a,button').filter(e => visible(e) && /^(?:\+\s*)?(?:加入|添加到|添加至)豆列$/.test(trim(e.textContent)));
    if (buttons.length !== 1) {
      return fail(
        '未找到唯一原生豆列按钮；请手动处理',
        'structure',
        diagInfo({
          doulistBtns: qa('a,button,span')
            .filter(e => visible(e) && /豆列/.test(e.textContent))
            .slice(0, 8)
            .map(e => ({ tag: e.tagName, cls: e.className, text: trim(e.textContent).slice(0, 24) })),
        })
      );
    }
    buttons[0].click();
    return { opened: true };
  }

  if (op === 'dialog') {
    const auth = authInfo();
    if (!ownerMatches(auth)) {
      return fail(
        '提交前账户无法核实或发生变化',
        'structure',
        diagInfo({ explicitId: !!auth.explicitId, loggedIn: auth.loggedIn, hasAcct: !!auth.accountLabel })
      );
    }
    if (idOf(location.href) !== args.id) return fail('原生弹窗页面已跳转', 'structure', diagInfo());
    const forms = qa('[id^="dui-dialog"] form,.dui-dialog form').filter(f => visible(f) && qa('input[name="dl_id"]', f).length);
    const unique = [...new Set(forms)];
    if (!unique.length) return { waiting: true };

    const formDiag = () =>
      diagInfo({
        dialogs: qa('[id^="dui-dialog"],.dui-dialog').filter(visible).length,
        iframes: qa('[id^="dui-dialog"] iframe,.dui-dialog iframe').filter(visible).length,
        forms: unique.length,
        controls: qa('input,textarea,button', unique[0] || document)
          .slice(0, 20)
          .map(e => ({
            tag: e.tagName,
            type: e.type || '',
            name: e.name || '',
            vis: visible(e),
            btn:
              /^(?:BUTTON|SUBMIT)$/i.test(e.tagName) || e.type === 'submit' || e.type === 'button'
                ? trim(e.value || e.textContent).slice(0, 20)
                : '',
          })),
      });

    if (unique.length !== 1) return fail('出现多个豆列表单', 'structure', formDiag());
    const form = unique[0];
    const targets = qa('input[name="dl_id"]', form).filter(e => e.value === args.target);
    if (targets.length !== 1) return fail('当前账户原生弹窗没有唯一目标豆列', 'structure', formDiag());
    const target = targets[0];
    const formAction = form.action;
    const formMethod = form.method;
    if (target.disabled) return fail('目标豆列控件不可用', 'structure', formDiag());

    // Radio is a selection; a checked checkbox might represent existing membership. Never toggle existing boxes off.
    if (!['radio', 'checkbox'].includes(target.type)) return fail('不支持的目标控件', 'structure', formDiag());
    if (target.type === 'checkbox' && target.checked) {
      return fail('目标复选框已经勾选，需人工检查', 'structure', formDiag());
    }

    const otherChecked = () =>
      qa('input[name="dl_id"]:checked', form)
        .filter(e => e !== target && e.type === 'checkbox')
        .map(e => e.value)
        .sort()
        .join(',');
    const initialOther = otherChecked();
    const otherSelectionsSafe = () =>
      target.type === 'radio' ? !qa('input[name="dl_id"]:checked', form).some(e => e !== target) : otherChecked() === initialOther;

    const comments = qa('textarea[name="comment"],input[name="comment"],textarea[name="desc"]', form).filter(visible);
    const submitNodes = [
      ...new Set([
        ...qa('button[type="submit"],input[type="submit"],button:not([type])', form),
        ...qa('input[type="button"]', form),
      ]),
    ];
    const submits = submitNodes.filter(
      e => visible(e) && !e.disabled && /^(确定|添加|保存|提交|加入|完成|确认|加入豆列|添加到豆列)$/.test(trim(e.value || e.textContent))
    );
    if (submits.length !== 1 || comments.length !== 1) {
      return fail('原生表单结构不明确，停止写入', 'structure', formDiag());
    }
    const comment = comments[0];
    if (comment.disabled || comment.readOnly) return fail('备注控件不可编辑', 'structure', formDiag());
    if (comment.maxLength >= 0 && args.note.length > comment.maxLength) {
      return fail('备注超过原生表单长度限制', 'structure', formDiag());
    }

    // A clearly labeled native broadcast control is additional negative evidence only.
    // Absence is NOT proof of silence. Do not change global settings or toggle unknown controls.
    const broadcastRisk = () =>
      qa('input[type=checkbox],input[type=radio],[role=switch]', form)
        .filter(e => visible(e) && e.name !== 'dl_id')
        .some(e => {
          const label = trim(
            [e.getAttribute('aria-label'), ...Array.from(e.labels || []).map(l => l.textContent), e.closest('label')?.textContent]
              .filter(Boolean)
              .join(' ')
          );
          if (
            !/(?:允许向豆列添加内容时(?:发送|发)动态|同步(?:到|至)?(?:我的)?(?:动态|广播)|(?:发送|发布|发)(?:动态|广播)|分享到(?:我的)?(?:动态|广播))/.test(
              label
            )
          ) {
            return false;
          }
          // Negative labels and nonstandard widgets are deliberately not interpreted as affirmative evidence.
          if (/不(?:允许|同步|发送|发布|发|分享)|禁止|关闭|取消/.test(label)) return true;
          return e.tagName === 'INPUT' ? e.checked !== false : e.getAttribute('aria-checked') !== 'false';
        });

    if (broadcastRisk()) return fail('原生表单存在已开启或无法解释的广播选项；请人工核对，未发送本次提交', 'silent');
    if (!args.commit) {
      return { ready: true, targetLabel: trim(target.closest('label,li')?.textContent), commentMax: comment.maxLength };
    }

    if (!target.checked) target.click();
    if (!target.checked || !otherSelectionsSafe()) {
      return fail('未能安全选中目标豆列（或原有豆列勾选状态异常变化）');
    }
    comment.value = args.note;
    comment.dispatchEvent(new Event('input', { bubbles: true }));
    comment.dispatchEvent(new Event('change', { bubbles: true }));

    if (
      !form.isConnected ||
      !target.isConnected ||
      !comment.isConnected ||
      !submits[0].isConnected ||
      !form.contains(target) ||
      !form.contains(comment) ||
      !form.contains(submits[0]) ||
      form.action !== formAction ||
      form.method !== formMethod ||
      target.value !== args.target ||
      target.disabled ||
      submits[0].disabled ||
      !target.checked ||
      !otherSelectionsSafe() ||
      comment.value !== args.note ||
      !ownerMatches(authInfo()) ||
      idOf(location.href) !== args.id ||
      broadcastRisk()
    ) {
      return fail('提交前表单发生变化，未点击提交按钮；原生事件副作用尚未证实');
    }
    submits[0].click();
    return { submitted: true };
  }

  return fail('未知操作');
}

// Snapshot evidence contract: one typed canonical subject per row, no duplicate IDs.
export function pageEvidence(x) {
  if (!x || !Number.isSafeInteger(x.rows) || x.rows < 0 || !Array.isArray(x.ids) || !Array.isArray(x.rowKeys) || x.rowKeys.length !== x.rows) {
    return false;
  }
  if (x.rows === 0) return x.empty === true && x.ids.length === 0 && !x.next && (x.count === null || x.count === 0);
  if (
    !x.recognized ||
    x.empty ||
    new Set(x.rowKeys).size !== x.rows ||
    x.rowKeys.some(k => typeof k !== 'string' || !/^https:\/\/(?:music|movie|book)\.douban\.com\/subject\/\d+$/.test(k))
  ) {
    return false;
  }
  const ids = x.rowKeys.map(subjectId).filter(Boolean);
  return (
    ids.length === x.ids.length &&
    ids.every((id, i) => id === x.ids[i]) &&
    (x.count === null || (Number.isSafeInteger(x.count) && x.count >= x.rows))
  );
}

function searchCard(card) {
  const fullTitle = String(card.title || '').trim();
  const titleParts = fullTitle.split(/\s+\/\s+/).filter(Boolean);
  const latin = /\p{Script=Latin}/u;
  const eastAsian = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
  // A title can carry several translations. Keep compound titles in the same script intact.
  const translatedTitle = titleParts.length > 2 &&
    titleParts.filter(part => latin.test(part)).length === 1 &&
    titleParts.every(part => latin.test(part) !== eastAsian.test(part));
  const fields = String(card.meta || '').split(/\s+\/\s+/);
  const date = fields.findIndex((field, i) => i > 0 && /^(?:19|20)\d{2}/.test(field.trim()));
  return {
    ...card,
    url: subjectUrl(card.id),
    source: 'search-card',
    titleAliases: [...(card.titleAliases || []), ...(titleParts.length === 2 || translatedTitle ? titleParts : [])],
    artist: card.artist || (date < 0 ? (/\p{L}/u.test(fields[0]) && !/人\s*评价|暂无评分/.test(fields[0]) ? fields[0] : '')
      : fields.slice(0, date).join(' / ')),
    year: card.year || (date < 0 ? '' : fields[date].trim().slice(0, 4)),
    edition: card.edition || (date < 0 ? '' : fields.slice(date + 1).join(' / ')),
  };
}

function alternateQuery(row, aliases) {
  const original = (row.artist + ' ' + row.title).trim();
  const accent = foldLatin(original);
  if (accent !== original) return accent;
  const artist = String(row.artist || '').trim();
  const article = artist.replace(/^the\s+/i, '');
  if (artist !== article && artistRelation(artist, article, aliases) === 'artist-article') return article + ' ' + row.title;
  const alias = Object.keys(aliases).find(name => exactNorm(name) !== exactNorm(artist) && artistRelation(artist, name, aliases) === 'artist-alias');
  if (alias) return alias + ' ' + row.title;
  const title = String(row.title || '').trim();
  return title !== original && (title.length >= 10 || title.split(/\s+/).length >= 2) ? title : null;
}

const SEARCH_NAVIGATIONS = 6;

export class BrowserAdapter {
  constructor({ onStatus = () => {}, interval = 1800, traffic = null, silent = new SilentGate(), paused = () => false } = {}) {
    this.traffic = traffic;
    this.silent = silent;
    this.paused = paused;
    this.tab = null;
    this.onStatus = onStatus;
    this.interval = Math.max(400, interval);
    this.last = 0;
    this.owner = null;
    this.ownerLabel = null;
    this.memberHint = null;
    this.lastDiagnostic = null;
    this.metrics = { navigationAttempts: 0 };
  }

  async navigate(url, { searchRead = false } = {}) {
    if (searchRead && globalThis.navigator?.onLine === false) {
      throw Object.assign(Error('本机离线，搜索已暂停'), {
        code: 'offline', phase: 'search', stage: 'navigate', notSent: true, searchPaused: true,
      });
    }
    if (this.traffic) await this.traffic.before('navigation');
    try {
      return await this.navigatePage(url, { searchRead });
    } catch (e) {
      await this.pageFault(e, { searchRead, stage: 'navigate' });
      throw e;
    }
  }

  async pageFault(error, { searchRead, stage, commit = false }) {
    error.stage ??= stage;
    error.phase ??= searchRead ? 'search' : commit ? 'write' : 'read';
    error.documentId ??= this.documentId || null;
    error.responseStatus ??= null;
    error.commitMayHaveOccurred ??= commit && !error.notSent;
    if (searchRead && (!error.code || error.code === 'unknown')) {
      if (/No tab with id|tab (?:has been )?closed/i.test(error.message)) {
        this.tab = null;
        error.code = 'tab-closed';
      } else if (globalThis.navigator?.onLine === false) {
        error.code = 'offline';
      }
    }
    error.code ??= 'unknown';
    if (searchRead && ['offline', 'tab-closed', 'read-timeout'].includes(error.code)) error.searchPaused = true;
    if (this.traffic && !error.trafficStop) {
      if (!['login', 'not-sent', 'silent'].includes(error.code)) await this.traffic.fault(error);
      error.networkHalt = true;
    }
  }

  async navigatePage(url, { searchRead = false } = {}) {
    const u = new URL(url);
    if (!['https://music.douban.com', 'https://search.douban.com', 'https://www.douban.com'].includes(u.origin)) {
      throw Error('不允许的导航');
    }
    const withTimeout = (promise, ms, msg) => {
      let timer;
      return Promise.race([
        promise,
        new Promise((_, rej) => {
          timer = setTimeout(() => rej(Error(msg)), ms);
        }),
      ]).finally(() => clearTimeout(timer));
    };
    const checkPaused = () => {
      if (this.paused?.()) {
        throw Object.assign(Error('用户已暂停当前页面访问'), { code: 'not-sent', notSent: true, trafficStop: true });
      }
    };

    await wait(Math.max(0, this.interval - (Date.now() - this.last)));
    checkPaused();
    this.last = Date.now();
    this.metrics.navigationAttempts++;
    this.onStatus('访问 ' + u.hostname + u.pathname);

    let old = null;
    if (this.tab !== null) {
      try {
        old = await withTimeout(chrome.tabs.get(this.tab), 4000, '读取标签页超时');
      } catch (e) {
        this.tab = null;
        if (searchRead && /No tab with id|tab (?:has been )?closed/i.test(e.message)) {
          throw Object.assign(Error('豆瓣辅助标签页已关闭，搜索已暂停'), { code: 'tab-closed', notSent: true });
        }
      }
    }

    const docStamp = async () => {
      try {
        const r = (
          await withTimeout(
            chrome.scripting.executeScript({
              target: { tabId: this.tab },
              injectImmediately: true,
              func: () => ({
                t: performance.timeOrigin,
                ready: document.readyState,
                hasNav: !!document.querySelector('#db-global-nav'),
                responseStatus: performance.getEntriesByType('navigation')[0]?.responseStatus,
                restricted: /^(访问异常|安全验证|禁止访问|403 Forbidden|Too Many Requests)/i.test(document.title) ||
                  !!document.querySelector('input[name*=captcha],#captcha_image,iframe[src*=captcha]'),
              }),
            }),
            3000,
            '读取文档状态超时'
          )
        )[0];
        const val = r?.result;
        const t = typeof val === 'object' && val !== null ? val.t : val;
        const ready = typeof val === 'object' && val !== null ? val.ready : 'complete';
        const hasNav = typeof val === 'object' && val !== null ? !!val.hasNav : true;
        return r?.documentId
          ? { id: r.documentId, stamp: r.documentId, ready, hasNav, responseStatus: val?.responseStatus, restricted: val?.restricted }
          : Number.isFinite(t)
            ? { id: null, stamp: t, ready, hasNav }
            : null;
      } catch {
        return null;
      }
    };

    const previousStamp = old ? await docStamp() : null;
    this.documentId = null;
    let loaded = false;
    let loading = false;
    const listener = (id, change) => {
      if (id !== this.tab) return;
      if (change.status === 'loading') {
        loading = true;
        loaded = false;
      }
      if (change.status === 'complete' && loading) loaded = true;
    };
    if (old) chrome.tabs.onUpdated.addListener(listener);

    try {
      if (!old) {
        this.tab = (await withTimeout(chrome.tabs.create({ url, active: false }), 8000, '创建标签页超时')).id;
      } else if (old.url === url) {
        await withTimeout(chrome.tabs.reload(this.tab), 8000, '刷新标签页超时');
      } else {
        await withTimeout(chrome.tabs.update(this.tab, { url }), 8000, '更新标签页超时');
      }

      const start = Date.now();
      let end = start + 25000;
      let extendedDoc = null;
      let lastVerifiedStamp = null;
      const matchesTarget = actual => {
        if (!actual || actual.origin !== u.origin) return false;
        if (u.origin === 'https://www.douban.com' && u.pathname === '/mine/' && /^\/people\/[^/]+\/?$/.test(actual.pathname)) {
          return true;
        }
        return (
          actual.pathname.replace(/\/$/, '') === u.pathname.replace(/\/$/, '') &&
          [...u.searchParams].every(([k, v]) =>
            k === 'search_text'
              ? String(actual.searchParams.get(k) ?? '').trim().replace(/\s+/g, ' ') === v.trim().replace(/\s+/g, ' ')
              : actual.searchParams.get(k) === v
          ) &&
          (!u.pathname.startsWith('/doulist/') ||
            ((actual.searchParams.get('start') || '0') === (u.searchParams.get('start') || '0') &&
              !actual.searchParams.get('sub_type') &&
              (!actual.searchParams.get('playable') || actual.searchParams.get('playable') === '0')))
        );
      };

      while (true) {
        checkPaused();
        let t;
        try {
          t = await withTimeout(chrome.tabs.get(this.tab), 4000, '读取标签页状态超时');
        } catch (e) {
          this.tab = null;
          const code = /No tab with id|tab (?:has been )?closed/i.test(e.message) ? 'tab-closed' : 'unknown';
          throw Object.assign(Error('豆瓣辅助标签页已关闭或无响应：' + e.message), { code });
        }
        let actual = null;
        try {
          actual = new URL(t.url);
        } catch {}
        if (actual && (!old || t.url !== old.url || loaded || t.status === 'complete')) {
          if (/captcha|verify/i.test(actual.pathname)) {
            throw Object.assign(Error('访问限制或验证码：请停止自动访问'), { code: 'restricted' });
          }
          if (actual.hostname === 'accounts.douban.com' || /login/i.test(actual.pathname)) {
            throw Object.assign(Error('需要登录豆瓣，请登录后恢复'), { code: 'login' });
          }
          if (t.status === 'complete' && !t.pendingUrl && actual.origin !== u.origin && actual.protocol !== 'about:') {
            throw Error('页面跳转至其他站点，停止');
          }
        }
        const mineEarly = u.origin === 'https://www.douban.com' && u.pathname === '/mine/' && !t.pendingUrl && matchesTarget(actual);
        const slowAdEarly = Date.now() - start >= 6000 && !t.pendingUrl && matchesTarget(actual);
        const readyCheck = (t.status === 'complete' && !t.pendingUrl) || mineEarly || slowAdEarly;
        const stamp = readyCheck && ((old && previousStamp !== null) || mineEarly || slowAdEarly) ? await docStamp() : null;
        const freshDoc =
          !old ||
          (previousStamp !== null
            ? stamp !== null && stamp.stamp !== previousStamp.stamp
            : loaded || (mineEarly && t.url !== old.url));
        if (searchRead && freshDoc && matchesTarget(actual) && stamp?.id) {
          lastVerifiedStamp = stamp;
          if (stamp.restricted || [403, 429].includes(stamp.responseStatus)) {
            throw Object.assign(Error('访问限制或验证码：请停止自动访问'), {
              code: 'restricted', responseStatus: stamp.responseStatus, documentId: stamp.id,
            });
          }
          if (extendedDoc && extendedDoc !== stamp.id) throw Error('续等期间标签页文档变化');
        }
        const domReady = t.status === 'complete' || (stamp !== null && stamp.ready !== 'loading' && stamp.hasNav);
        if (readyCheck && freshDoc && domReady && !t.pendingUrl && matchesTarget(actual)) {
          this.documentId = (stamp || (await docStamp()))?.id || null;
          await wait(250);
          return;
        }
        if (Date.now() >= end) {
          if (searchRead && !extendedDoc && !t.pendingUrl && matchesTarget(actual) &&
              lastVerifiedStamp?.id && stamp?.id === lastVerifiedStamp.id) {
            extendedDoc = stamp.id;
            end = Date.now() + 5000;
            this.onStatus('页面加载较慢，正在同一文档续等');
          } else {
            const responseStatus = stamp?.id === lastVerifiedStamp?.id ? lastVerifiedStamp?.responseStatus : null;
            throw Object.assign(Error('页面加载超时或未确认新文档加载，可查看本次豆瓣页面'), {
              code: responseStatus >= 200 && responseStatus < 300 ? 'read-timeout' :
                globalThis.navigator?.onLine === false ? 'offline' : 'unknown',
              responseStatus, documentId: stamp?.id,
            });
          }
        }
        await wait(250);
      }
    } finally {
      if (old) chrome.tabs.onUpdated.removeListener(listener);
    }
  }

  async op(name, args = {}, timeout = 9000, { searchRead = false } = {}) {
    const kind = name === 'open-dialog' ? 'dialog' : name === 'dialog' && args.commit ? 'commit' : null;
    if (kind) this.silent.check(this.owner, args.target);
    if (kind && this.traffic) await this.traffic.before(kind);
    // Recheck after the rate-limit wait; count attempts before any native click.
    if (kind) {
      this.silent.check(this.owner, args.target);
      args = { ...args, owner: this.owner, ownerLabel: this.ownerLabel };
      if (kind === 'commit') this.silent.consume(this.owner, args.target);
    }
    try {
      return await this.inspect(name, args, timeout, { searchRead });
    } catch (e) {
      await this.pageFault(e, { searchRead, stage: name, commit: !!args.commit });
      throw e;
    }
  }

  async inspect(name, args = {}, timeout = 9000, { searchRead = false } = {}) {
    let end = Date.now() + timeout;
    let extended = false;
    let responseStatus = null;
    const documentId = this.documentId || null;
    const mutating = name === 'open-dialog' || (name === 'dialog' && args.commit);
    const stage =
      name === 'dialog' && args.commit
        ? '提交'
        : name === 'receipt'
          ? '读取提交结果'
          : name === 'open-dialog'
            ? '打开原生弹窗'
            : '读取页面';
    while (true) {
      if (!mutating && this.paused?.()) {
        throw Object.assign(Error('已暂停页面读取'), { code: 'not-sent', notSent: true, trafficStop: true });
      }
      let out;
      let timer;
      try {
        const exec = chrome.scripting.executeScript({
          target: { tabId: this.tab, ...(this.documentId ? { documentIds: [this.documentId] } : {}) },
          injectImmediately: true,
          func: inspectPage,
          args: [name, args],
        });
        const deadline = new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(Object.assign(Error('页面脚本响应超时'), { code: 'timeout' })),
            Math.max(0, end - Date.now())
          );
        });
        const result = (await Promise.race([exec, deadline]))[0];
        out = result?.result;
        if (searchRead && out?.waiting && documentId && result?.documentId === documentId) {
          responseStatus = out.responseStatus;
        }
      } catch (e) {
        const error = `${stage}：${e.message}`;
        const code = searchRead && /No tab with id|tab (?:has been )?closed/i.test(e.message) ? 'tab-closed'
          : searchRead && globalThis.navigator?.onLine === false ? 'offline' : e.code || 'script';
        if (code === 'tab-closed') this.tab = null;
        this.lastDiagnostic = { at: new Date().toISOString(), op: name, code, error, commit: !!args.commit };
        throw Object.assign(Error(error), { code, documentId, responseStatus: null });
      } finally {
        clearTimeout(timer);
      }
      if (out?.error) {
        this.lastDiagnostic = {
          at: new Date().toISOString(),
          op: name,
          code: out.code,
          error: out.error,
          commit: !!args.commit,
          diag: out.diag || null,
        };
        throw Object.assign(Error(out.error), {
          code: out.code,
          diagnostic: out.diag || null,
          responseStatus: out.diag?.responseStatus,
          notSent: out.code === 'not-sent' || out.code === 'silent',
          networkHalt: out.code === 'silent',
        });
      }
      if (out && !out.waiting) {
        if (out.diag) this.lastDiagnostic = { at: new Date().toISOString(), op: name, code: 'unrecognized', diag: out.diag };
        return out;
      }
      if (mutating || Date.now() >= end) {
        if (searchRead && !extended && responseStatus >= 200 && responseStatus < 300) {
          extended = true;
          end = Date.now() + 5000;
          this.onStatus('页面内容较慢，正在同一文档续等');
        } else {
          break;
        }
      }
      await wait(Math.min(350, Math.max(0, end - Date.now())));
    }
    const error = mutating ? `${stage}结果未确认，禁止再次点击` : `${stage}超时`;
    const code = searchRead && globalThis.navigator?.onLine === false ? 'offline'
      : searchRead && responseStatus >= 200 && responseStatus < 300 ? 'read-timeout' : 'no-result';
    this.lastDiagnostic = { at: new Date().toISOString(), op: name, code, error, commit: !!args.commit };
    throw Object.assign(Error(error), { code, documentId, responseStatus });
  }

  async detail(url, options) {
    const id = subjectId(url);
    if (!id) throw Error('必须是豆瓣音乐条目 HTTPS URL');
    await this.navigate(subjectUrl(id), options);
    return this.op('detail', { id }, 12000, options);
  }

  async search(row, { aliases = {}, checkpoint, onCheckpoint = async () => {} } = {}) {
    const options = { searchRead: true };
    const queries = [...(checkpoint?.queries || [])];
    const items = new Map((checkpoint?.items || []).map(c => [c.id, c]));
    const groups = new Set(checkpoint?.groups || []);
    const trace = [...(checkpoint?.trace || [])];
    let navigations = checkpoint?.navigations || 0;
    let retryUsed = !!checkpoint?.retryUsed;
    const save = async () => onCheckpoint({
      queries: [...queries], items: [...items.values()], groups: [...groups],
      trace: [...trace], navigations, retryUsed,
    });
    const read = async (stage, action, apply) => {
      while (navigations < SEARCH_NAVIGATIONS) {
        navigations++;
        await save();
        let response;
        try {
          response = await action();
        } catch (e) {
          if (e.notSent) navigations--;
          trace.push({ stage, event: 'interrupted', code: e.code || 'unknown', navigation: navigations });
          await save();
          if (e.code !== 'read-timeout' || !(e.responseStatus >= 200 && e.responseStatus < 300) ||
              retryUsed || navigations >= SEARCH_NAVIGATIONS || this.paused?.() ||
              (this.traffic && !(await this.traffic.reserveReadRetry()))) throw e;
          retryUsed = true;
          trace.push({ stage, event: 'short-retry', navigation: navigations });
          await save();
          this.onStatus('页面响应暂时超时，5–7 秒后重试一次');
          const sleep = this.traffic?.sleep || wait;
          await sleep(5000 + Math.floor((this.traffic?.random || Math.random)() * 2001));
          continue;
        }
        apply(response);
        trace.push({ stage, event: 'read', navigation: navigations,
          ...(stage.startsWith('Q') ? { query: queries.at(-1).query, cards: queries.at(-1).ids.length } : {}) });
        await save();
        if (this.traffic) await this.traffic.readSucceeded();
        return;
      }
    };
    const readQuery = query => read('Q' + queries.length, async () => {
      const url = musicSearchUrl(query);
      await this.navigate(url, options);
      return this.op('search', { query }, 16000, options);
    }, response => {
      const cards = (response.cards || []).slice(0, 60).filter(c => /^\d+$/.test(c?.id || '')).map(searchCard);
      const ids = [...new Set([...(response.ids || []), ...cards.map(c => c.id)])].filter(id => /^\d+$/.test(id)).slice(0, 60);
      queries.push({ query, cards, ids, empty: response.empty === true && !ids.length, truncated: !!response.truncated });
    });
    const readDetail = id => read('detail', () => this.detail(subjectUrl(id), options), detail => {
      const prev = items.get(id);
      const conflict = !!(prev?.groupConflict || detail.groupConflict ||
        (prev?.source === 'version-summary' && prev.versionGroup !== detail.versionGroup));
      items.set(id, { ...prev, ...detail, groupConflict: conflict,
        ...(detail.ratingState === 'missing' && prev?.ratingState === 'exact'
          ? { ratingState: 'exact', ratingCount: prev.ratingCount } : {}),
        groupComplete: prev?.groupComplete ?? detail.groupComplete,
        retrievalTruncated: queries.some(q => q.truncated),
      });
    });
    const readGroup = anchor => {
      const group = anchor.versionGroup;
      return read('versions', async () => {
        await this.navigate(group, options);
        return this.op('versions', { group, seed: anchor.id }, 9000, options);
      }, response => {
        groups.add(group);
        for (const summary of response.items || []) {
          const prev = items.get(summary.id);
          const groupConflict = !!(prev?.groupConflict || (prev?.source === 'detail' && prev.versionGroup !== group));
          const combined = prev?.source === 'detail' ? { ...summary, ...prev } : summary;
          items.set(summary.id, {
            ...combined, groupConflict, groupComplete: !!response.complete,
            ...(prev?.ratingState === 'missing' && summary.ratingState === 'exact'
              ? { ratingState: 'exact', ratingCount: summary.ratingCount } : {}),
          });
        }
        if (!response.complete) {
          items.set(anchor.id, { ...items.get(anchor.id), groupComplete: false, searchUnresolved: true });
        }
      });
    };
    const q0 = (row.artist + ' ' + row.title).trim();
    const q1 = alternateQuery(row, aliases);
    if (!queries.length && navigations < SEARCH_NAVIGATIONS) await readQuery(q0);
    let result = [];
    while (true) {
      const unread = new Map();
      for (const q of queries) {
        for (const card of q.cards) {
          if (!items.has(card.id)) unread.set(card.id, card);
        }
        for (const id of q.ids) {
          if (!unread.has(id) && !items.has(id)) unread.set(id, null);
        }
      }
      const ranked = [...unread].map(([id, card]) => ({ id, card, points: card ? retrievalScore(row, card, aliases) : 0 }))
        .sort((a, b) => b.points - a.points || (b.card?.ratingCount ?? -1) - (a.card?.ratingCount ?? -1));
      const observed = [...items.values()];
      const observedDecision = match(row, observed, aliases);
      const anchor = observedDecision.candidates.find(c => c.source === 'detail' && c.eligible && c.year === row.year);
      const suggested = observedDecision.candidates.find(c => c.id === observedDecision.suggestedId);
      const evidenceAnchor = anchor || suggested;
      const rivals = evidenceAnchor ? ranked.filter(x => x.card && hasMaterialRival(row, evidenceAnchor, x.card, aliases)) : [];
      const legacyUnresolved = evidenceAnchor && ranked.some(x => !x.card);
      result = observed.concat(rivals.map(x => x.card));
      if (navigations >= SEARCH_NAVIGATIONS) {
        if (legacyUnresolved) {
          result = result.map(c => c.id === evidenceAnchor.id ? { ...c, searchUnresolved: true } : c);
        }
        break;
      }
      const groupAnchor = anchor?.versionGroup ? anchor : anchor && observedDecision.candidates.find(c =>
        c.source === 'detail' && c.eligible && c.versionGroup && hasMaterialRival(row, anchor, c, aliases));
      if (groupAnchor && !groups.has(groupAnchor.versionGroup) && (rivals.length || legacyUnresolved ||
          observed.some(c => !c.versionGroup && hasMaterialRival(row, groupAnchor, c, aliases)))) {
        await readGroup(groupAnchor);
        continue;
      }
      if (rivals.length || observedDecision.detailId) {
        await readDetail(rivals[0]?.id || observedDecision.detailId);
        continue;
      }
      if (legacyUnresolved) {
        await readDetail(ranked[0].id);
        continue;
      }
      if (observedDecision.searchState === 'preselected' || observedDecision.searchState === 'suggested' || anchor) break;
      if (queries.length === 1 && q1 && exactNorm(q0) !== exactNorm(q1) && navigations <= SEARCH_NAVIGATIONS - 2 &&
          (!ranked.length || navigations >= 3)) {
        await readQuery(q1);
        continue;
      }
      if (!ranked.length) break;
      await readDetail(ranked[0].id);
    }
    const final = match(row, result, aliases);
    trace.push({ stage: 'decision', event: final.searchState, code: final.decisionReasons[0]?.code, navigation: navigations });
    Object.defineProperties(result, {
      trace: { value: trace },
      explicitEmpty: { value: queries.length > 0 && queries.every(q => q.empty) },
      cacheable: { value: !result.some(c => c.searchUnresolved || c.source === 'search-card') &&
        !final.detailId },
    });
    return result;
  }

  async snapshot(target, soughtId = null, options = {}) {
    try {
      return await this.snapshotPages(target, soughtId, options);
    } catch (e) {
      if (this.traffic && !e.trafficStop && !e.networkHalt) {
        if (e.code !== 'login' && e.code !== 'not-sent' && e.code !== 'silent') {
          await this.traffic.fault(e.message);
        }
        e.networkHalt = true;
      }
      throw e;
    }
  }

  async resolveOwner(hintedLabel = null) {
    await this.navigate('https://www.douban.com/mine/');
    const who = await this.op('whoami');
    if (!who?.owner) throw Object.assign(Error('未识别登录账户，请先登录豆瓣'), { code: 'login' });
    return { owner: who.owner, label: who.accountLabel || hintedLabel || null };
  }

  async snapshotPages(target, soughtId = null, { chronological = false } = {}) {
    const base = listUrl(target) + (chronological ? '?sort=time&sub_type=' : '');
    let url = base;
    const seen = new Set();
    const ids = new Set();
    const rowKeys = new Set();
    const notes = {};
    let total = 0;
    let expected = null;
    let complete = true;
    let title = '';
    let owner = null;

    while (url && seen.size < 100) {
      if (seen.has(url)) throw Error('分页循环');
      seen.add(url);
      await this.navigate(url);
      const x = await this.op('list', { target });

      let pageOwner = x.owner;
      let pageLabel = x.accountLabel || null;
      if (!pageOwner) {
        if (!x.loggedIn) {
          if (x.diag) this.lastDiagnostic = { at: new Date().toISOString(), op: 'list', code: 'login', diag: x.diag };
          throw Object.assign(Error('未识别登录账户，请先登录豆瓣'), { code: 'login', diagnostic: x.diag || null });
        }
        if (this.owner && (!this.ownerLabel || !pageLabel || pageLabel === this.ownerLabel)) {
          pageOwner = this.owner;
        } else {
          const who = await this.resolveOwner(pageLabel);
          pageOwner = who.owner;
          pageLabel = who.label || pageLabel;
        }
      }
      if (owner && owner !== pageOwner) throw Error('账户发生变化');
      owner = pageOwner;
      this.silent.checkBinding(owner, target);
      if (this.owner && this.owner !== owner) {
        throw Error('账户已变化，停止；请先结清旧计划并关闭、重新打开工作台，不会重置访问预算');
      }
      this.owner = owner;
      if (pageLabel) this.ownerLabel = pageLabel;
      title = x.title;

      const empty = x.empty === true && x.rows === 0 && !x.next && (x.count === null || x.count === 0);
      const valid = pageEvidence(x) && (!empty || seen.size === 1);
      if (chronological && (!x.chronological || x.musicRows !== true)) {
        if (x.diag) this.lastDiagnostic = { at: new Date().toISOString(), op: 'list', code: 'sort', diag: x.diag };
        throw Object.assign(Error('无法识别添加时间排序或音乐条目结构；请勿继续严格导入'), { diagnostic: x.diag || null });
      }
      if (!valid) {
        complete = false;
        if (x.diag) this.lastDiagnostic = { at: new Date().toISOString(), op: 'list', code: 'unrecognized', diag: x.diag };
        if (this.traffic) {
          throw Object.assign(Error('豆列页结构异常或成员证据不明确，停止扫描'), { diagnostic: x.diag || null });
        }
        break;
      }
      if (x.rowKeys.some(k => rowKeys.has(k))) {
        complete = false;
        if (this.traffic) throw Error('豆列重复分页，停止扫描');
        break;
      }
      for (const k of x.rowKeys) rowKeys.add(k);
      total += x.rows;
      const itemCount = empty ? 0 : x.count;
      if (itemCount !== null) {
        if (expected !== null && expected !== itemCount) complete = false;
        expected = itemCount;
      }
      if (expected !== null && total > expected) complete = false;
      if (!complete) {
        if (this.traffic) throw Error('豆列计数或页面结构不一致，停止扫描');
        break;
      }
      for (const id of x.ids) ids.add(id);
      if (x.notes && typeof x.notes === 'object') {
        for (const [k, v] of Object.entries(x.notes)) {
          if (typeof v === 'string') notes[k] = v;
        }
      }
      if (soughtId && ids.has(soughtId)) {
        this.memberHint = { target, url, owner };
        return { ids: [...ids], notes, complete: false, title, owner, total, target };
      }
      if (x.next) {
        const n = new URL(x.next);
        if (
          n.origin !== 'https://www.douban.com' ||
          n.pathname.replace(/\/$/, '') !== `/doulist/${target}` ||
          (chronological && n.searchParams.get('sort') !== 'time') ||
          n.searchParams.get('sub_type') ||
          (n.searchParams.get('playable') && n.searchParams.get('playable') !== '0')
        ) {
          throw Error('分页链接不匹配');
        }
        url = n.href;
      } else {
        url = null;
      }
    }

    if (url || expected === null || expected !== total) complete = false;
    if (this.traffic && !complete) throw Error('无法证明豆列分页完整，停止扫描');
    return {
      ids: [...ids],
      notes,
      complete,
      title,
      owner,
      total,
      target,
      ...(chronological ? { displayOrder: 'newest' } : {}),
    };
  }

  async snapshotOrdered(target) {
    return this.snapshot(target, null, { chronological: true });
  }

  async contains(target, id) {
    const s = await this.snapshot(target, id);
    return s.ids.includes(id) ? 'present' : s.complete ? 'absent' : 'unknown';
  }

  async verifyMember(target, id) {
    const hint = this.memberHint;
    if (hint && hint.target === target && hint.owner === this.owner && hint.url !== listUrl(target)) {
      await this.navigate(hint.url);
      const x = await this.op('list', { target });
      const rowOwnerOK = x.owner
        ? x.owner === this.owner
        : x.loggedIn && (!this.ownerLabel || !x.accountLabel || x.accountLabel === this.ownerLabel);
      if (!rowOwnerOK || !pageEvidence(x)) {
        const e = Error('核验账户或页面结构异常，停止');
        if (this.traffic) {
          if (e.code !== 'login' && e.code !== 'not-sent' && e.code !== 'silent') {
            await this.traffic.fault(e.message);
          }
          e.networkHalt = true;
        }
        throw e;
      }
      if (pageEvidence(x) && x.ids.includes(id)) return 'present';
      // A stale page hint is never proof of absence; fall back to full independent scan.
    }
    return this.contains(target, id);
  }

  async malformedReceipt(message) {
    const e = Error(message);
    if (this.traffic) {
      await this.traffic.fault(message);
      e.networkHalt = true;
    }
    throw e;
  }

  async prepare(target, item) {
    if (!item.identity) throw Error('缺少审核时的身份快照；请重新审核后建立新版计划');
    this.silent.check(this.owner, target);
    await this.navigate(subjectUrl(item.id));
    assertIdentity(item, await this.op('detail', { id: item.id }));
    const opened = await this.op('open-dialog', { id: item.id, owner: this.owner, target });
    if (opened?.opened !== true) return this.malformedReceipt('无法证明原生弹窗已打开；停止');
    const ready = await this.op('dialog', { id: item.id, target, note: item.note, owner: this.owner, commit: false });
    if (ready?.ready !== true) return this.malformedReceipt('无法证明表单已就绪；停止');
    return ready;
  }

  async commit(target, item, { onClick = async () => {} } = {}) {
    this.silent.check(this.owner, target);
    const receipt = await this.op('dialog', { id: item.id, target, note: item.note, owner: this.owner, commit: true });
    if (receipt?.submitted !== true) return this.malformedReceipt('原生点击回执无法确认；禁止自动重发');
    await onClick();
    await wait(800);
    const result = await this.op('receipt', { id: item.id });
    if (result?.errors?.length) {
      const e = Error('提交后页面提示：' + result.errors.join('；') + '；仍需独立核验，禁止重发');
      this.lastDiagnostic = { at: new Date().toISOString(), op: 'receipt', code: 'site-error', error: e.message };
      if (this.traffic) {
        await this.traffic.fault(e.message);
        e.networkHalt = true;
      }
      throw e;
    }
  }

  async add(target, item) {
    await this.prepare(target, item);
    return this.commit(target, item);
  }

  async reveal(fallbackUrl = null, { musicOnly = false } = {}) {
    if (this.tab !== null) {
      try {
        const current = musicOnly ? await chrome.tabs.get(this.tab) : null;
        const url = current?.pendingUrl || current?.url;
        if (!musicOnly || !url || /^https:\/\/(?:search|music|sec)\.douban\.com(?:\/|$)/i.test(url)) {
          const tab = await chrome.tabs.update(this.tab, { active: true });
          if (tab?.windowId != null) await chrome.windows?.update?.(tab.windowId, { focused: true }).catch(() => {});
          return { opened: 'existing-tab', tabId: this.tab };
        }
      } catch {
        this.tab = null;
      }
    }
    if (fallbackUrl) {
      const u = new URL(fallbackUrl);
      if (!['https://music.douban.com', 'https://search.douban.com', 'https://www.douban.com'].includes(u.origin)) {
        throw Error('不允许打开非豆瓣页面');
      }
      const tab = await chrome.tabs.create({ url: u.href, active: true });
      return { opened: 'new-tab', tabId: tab?.id ?? null, url: u.href };
    }
    return { opened: 'none' };
  }
}

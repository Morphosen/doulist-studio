import { SilentGate } from './silent.js';
import { subjectId, subjectUrl, listUrl, assertIdentity, norm, exactNorm, aliasEqual } from './core.js';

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
  if (
    responseStatus === 403 ||
    responseStatus === 429 ||
    /captcha|verify/i.test(location.pathname) ||
    qa('input[name*=captcha],#captcha_image,iframe[src*=captcha]').some(visible) ||
    /^(访问异常|安全验证|禁止访问|403 Forbidden|Too Many Requests)/i.test(document.title)
  ) {
    return fail('访问限制或验证码：请停止自动访问', 'restricted', diagInfo({ title: trim(document.title).slice(0, 40) }));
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
      const metaNode = q('.meta.abstract, .abstract, .pl, .info', card);
      const rawCardText = trim(card.innerText || card.textContent);
      const ratingMatch = rawCardText.match(/([\d,，]+)\s*人评价/);
      cardList.push({
        id: cardId,
        title: trim(titleNode?.textContent) || linkText,
        meta: trim(metaNode?.textContent),
        ratingCount: ratingMatch ? count(ratingMatch[1]) : null,
      });
    }
    if (ids.size) {
      const list = [...ids];
      const truncated = list.length > 6 || !!q('.paginator .next a[href],.pagination .next a[href]');
      return { ids: list.slice(0, truncated ? 4 : 6), cards: cardList.slice(0, 15), truncated };
    }
    if (/没有找到|没有相关|无搜索结果|暂无搜索结果/.test(q('#content,#root')?.innerText || '')) {
      return { ids: [], empty: true };
    }
    return { waiting: true };
  }

  if (op === 'versions') {
    if (groupOf(location.href) !== args.group) {
      return fail('版本页发生意外跳转', 'structure', diagInfo());
    }
    const root = q('#content');
    const heading = q('h1', root || document);
    if (!root || !heading || !/的全部版本/.test(heading.textContent)) return { waiting: true };
    const listRoot = q('.article', root) || root;
    const byId = new Map();
    let ambiguous = false;
    for (const a of qa('a[href]', listRoot)) {
      const id = idOf(a.href);
      if (!id || !trim(a.textContent) || byId.has(id)) continue;
      // Discover a self-contained record, never attribute a neighboring item's count.
      let card = a.parentElement;
      let meta = '';
      let ratingCount = null;
      let found = false;
      while (card && card !== listRoot) {
        const cardIds = new Set(qa('a[href]', card).map(x => idOf(x.href)).filter(Boolean));
        if (cardIds.size !== 1 || !cardIds.has(id)) break;
        const t = trim(card.innerText || card.textContent);
        const m = t.match(/([\d,，]+)\s*人评价/);
        const line = t
          .split(/\n/)
          .map(trim)
          .find(x => /\s\/\s/.test(x) && /\s\/\s*(?:19|20)\d{2}/.test(x));
        if (line && (m || /暂无评分|无人评价|评价人数不足/.test(t))) {
          meta = line;
          ratingCount = m ? count(m[1]) : null;
          found = true;
          break;
        }
        card = card.parentElement;
      }
      if (!found) {
        ambiguous = true;
        continue;
      }
      const parts = meta.split(/\s+\/\s+/);
      const titleParts = trim(a.textContent).split(/\s+\/\s+/);
      const title = titleParts.shift();
      const artist = parts[0];
      const year = parts[1]?.match(/(?:19|20)\d{2}/)?.[0] || '';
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
        albumType: parts[2] || '',
        edition: parts.slice(2).join(' / '),
        ratingCount,
        groupRatingCount: ratingCount,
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
    if (!info || !h) return { waiting: true };
    const fields = {};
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
              return;
            }
            key = raw.replace(/[:：]$/, '');
            fields[key] ??= '';
            return;
          }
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
    return {
      ratingCount,
      listenedCount: marks ? markCount(marks, '听过') : null,
      listeningCount: marks ? markCount(marks, '在听') : null,
      wishCount: marks ? markCount(marks, '想听') : null,
      coverUrl: coverOf(q('#mainpic img')?.src),
      versionGroup,
      id: args.id,
      url: `https://music.douban.com/subject/${args.id}/`,
      title,
      artist,
      titleAliases: clean('又名').split(/\s+\/\s+/).filter(Boolean),
      year: clean('发行时间').match(/(?:19|20)\d{2}/)?.[0] || '',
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

function rankSearchCards(cards, row, limit) {
  const rowTitle = norm(row.title);
  const exactTitle = exactNorm(row.title);
  const rowArtist = norm(row.artist);
  const seen = new Set();
  const scored = cards
    .filter(c => c?.id && !seen.has(c.id) && seen.add(c.id))
    .map((c, idx) => {
      const cTitle = norm(c.title);
      const cExactTitle = exactNorm(c.title);
      const cMeta = norm(c.meta);
      let pts = 0;
      if (exactTitle && cExactTitle === exactTitle) pts += 45;
      else if (rowTitle && cTitle.includes(rowTitle)) pts += 25;
      if (aliasEqual(row.artist, c.meta?.split(/\s*\/\s*/)[0] || '')) pts += 35;
      else if (rowArtist && (cMeta.includes(rowArtist) || cTitle.includes(rowArtist))) pts += 20;
      if (row.year && c.meta?.includes(row.year)) pts += 12;
      if (Number.isFinite(c.ratingCount) && c.ratingCount > 0) pts += Math.min(12, Math.log10(c.ratingCount + 1) * 2.5);
      return { id: c.id, pts, idx };
    });
  scored.sort((a, b) => b.pts - a.pts || a.idx - b.idx);
  return scored.slice(0, limit).map(x => x.id);
}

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

  async navigate(url) {
    if (this.traffic) await this.traffic.before('navigation');
    try {
      return await this.navigatePage(url);
    } catch (e) {
      if (this.traffic && !e.trafficStop) {
        if (e.code !== 'login' && e.code !== 'not-sent' && e.code !== 'silent') {
          await this.traffic.fault(e.message);
        }
        e.networkHalt = true;
      }
      throw e;
    }
  }

  async navigatePage(url) {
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
      } catch {
        this.tab = null;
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
          ? { id: r.documentId, stamp: r.documentId, ready, hasNav }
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
      const end = start + 25000;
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

      while (Date.now() < end) {
        checkPaused();
        let t;
        try {
          t = await withTimeout(chrome.tabs.get(this.tab), 4000, '读取标签页状态超时');
        } catch (e) {
          this.tab = null;
          throw Error('豆瓣辅助标签页已关闭或无响应：' + e.message);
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
        const domReady = t.status === 'complete' || (stamp !== null && stamp.ready !== 'loading' && stamp.hasNav);
        if (readyCheck && freshDoc && domReady && !t.pendingUrl && matchesTarget(actual)) {
          this.documentId = (stamp || (await docStamp()))?.id || null;
          await wait(250);
          return;
        }
        await wait(250);
      }
      throw Error('页面加载超时或未确认新文档加载（可点「查看豆瓣页」检查页面状态）');
    } finally {
      if (old) chrome.tabs.onUpdated.removeListener(listener);
    }
  }

  async op(name, args = {}, timeout = 9000) {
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
      return await this.inspect(name, args, timeout);
    } catch (e) {
      if (this.traffic && !e.trafficStop) {
        if (e.code !== 'login' && e.code !== 'not-sent' && e.code !== 'silent') {
          await this.traffic.fault(e.message);
        }
        e.networkHalt = true;
      }
      throw e;
    }
  }

  async inspect(name, args = {}, timeout = 9000) {
    const end = Date.now() + timeout;
    const mutating = name === 'open-dialog' || (name === 'dialog' && args.commit);
    const stage =
      name === 'dialog' && args.commit
        ? '提交'
        : name === 'receipt'
          ? '读取提交结果'
          : name === 'open-dialog'
            ? '打开原生弹窗'
            : '读取页面';
    while (Date.now() < end) {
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
        out = (await Promise.race([exec, deadline]))[0]?.result;
      } catch (e) {
        const error = `${stage}：${e.message}`;
        this.lastDiagnostic = { at: new Date().toISOString(), op: name, code: e.code || 'script', error, commit: !!args.commit };
        throw Error(error);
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
          notSent: out.code === 'not-sent' || out.code === 'silent',
          networkHalt: out.code === 'silent',
        });
      }
      if (out && !out.waiting) {
        if (out.diag) this.lastDiagnostic = { at: new Date().toISOString(), op: name, code: 'unrecognized', diag: out.diag };
        return out;
      }
      if (mutating) break;
      await wait(Math.min(350, Math.max(0, end - Date.now())));
    }
    const error = mutating ? `${stage}结果未确认，禁止再次点击` : `${stage}超时`;
    this.lastDiagnostic = { at: new Date().toISOString(), op: name, code: 'no-result', error, commit: !!args.commit };
    throw Error(error);
  }

  async detail(url) {
    const id = subjectId(url);
    if (!id) throw Error('必须是豆瓣音乐条目 HTTPS URL');
    await this.navigate(subjectUrl(id));
    return this.op('detail', { id }, 12000);
  }

  async search(row) {
    const url =
      'https://search.douban.com/music/subject_search?search_text=' +
      encodeURIComponent(`${row.artist} ${row.title}`) +
      '&cat=1003';
    await this.navigate(url);
    const s = await this.op('search', { query: `${row.artist} ${row.title}` }, 16000);
    const items = new Map();
    const groups = new Set();

    const merge = d => {
      const prev = items.get(d.id);
      const groupConflict = !!(
        prev?.groupConflict ||
        d.groupConflict ||
        (prev?.versionGroup && d.versionGroup && prev.versionGroup !== d.versionGroup)
      );
      items.set(d.id, {
        ...prev,
        ...d,
        groupConflict,
        groupRatingCount: prev?.groupRatingCount ?? d.groupRatingCount,
        groupComplete: d.groupComplete ?? prev?.groupComplete,
        retrievalTruncated: s.truncated,
      });
    };

    const candidateIds =
      Array.isArray(s.cards) && s.cards.length > 1
        ? rankSearchCards(s.cards, row, s.truncated ? 4 : 6)
        : s.ids || [];

    for (const id of candidateIds) {
      if (items.has(id)) continue;
      const detail = await this.detail(subjectUrl(id));
      merge(detail);
      const group = detail.versionGroup;
      if (!group || groups.has(group)) continue;
      groups.add(group);
      await this.navigate(group);
      const v = await this.op('versions', { group, seed: id });
      if (!v.complete) continue;
      for (const summary of v.items) {
        if (items.has(summary.id)) {
          const prev = items.get(summary.id);
          if (prev.versionGroup !== group) {
            merge({ ...prev, groupComplete: false, groupConflict: true });
            continue;
          }
          merge({ ...summary, ...prev, groupRatingCount: summary.groupRatingCount, groupComplete: true });
        } else {
          merge(summary);
        }
      }
      // Summaries can be used for review; the top-rated version must be independently read before auto-selection.
      const top = [...v.items]
        .filter(x => Number.isSafeInteger(x.groupRatingCount))
        .sort((a, b) => b.groupRatingCount - a.groupRatingCount)[0];
      if (top && items.get(top.id)?.source !== 'detail') {
        const d = await this.detail(subjectUrl(top.id));
        if (d.versionGroup === group) merge(d);
        else merge({ ...d, groupComplete: false, groupConflict: true });
      }
    }

    const result = [...items.values()];
    if (s.empty === true && (s.ids?.length || 0) === 0) {
      Object.defineProperty(result, 'explicitEmpty', { value: true });
    }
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

  async reveal(fallbackUrl = null) {
    if (this.tab !== null) {
      try {
        const tab = await chrome.tabs.update(this.tab, { active: true });
        if (tab?.windowId != null) await chrome.windows?.update?.(tab.windowId, { focused: true }).catch(() => {});
        return { opened: 'existing-tab', tabId: this.tab };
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

// Session-only human attestation, NOT a read of Douban privacy settings.
// No network calls, no settings mutation, no deletion. The gate is consumed before
// the native commit click, even if its result is subsequently lost.
export class SilentStop extends Error {
  constructor(message) {
    super(message);
    this.name = 'SilentStop';
    this.code = 'silent';
    this.notSent = true;
    this.networkHalt = true;
  }
}

export function accountId(value) {
  let s = String(value ?? '').trim();
  if (!s) return null;
  try {
    if (s.includes('://')) {
      const u = new URL(s);
      if (u.origin !== 'https://www.douban.com' || u.search || u.hash) return null;
      s = u.pathname.match(/^\/people\/([^/]+)\/?$/)?.[1] || '';
    }
  } catch {
    return null;
  }
  return /^[\w.%\-]+$/.test(s) && s.length <= 128 ? s : null;
}

export class SilentGate {
  constructor({ now = Date.now, maxAge = 2 * 3600000 } = {}) {
    this.now = now;
    this.maxAge = maxAge;
    this.close();
  }

  close() {
    this.permit = null;
    this.attempts = 0;
  }

  begin({ owner, target, confirmed, mode = 'pilot', tested = false } = {}) {
    this.close();
    const account = accountId(owner);
    if (confirmed !== true) throw new SilentStop('请先关闭当前账户的豆列动态发布开关，并勾选确认。');
    if (!account || !/^\d+$/.test(String(target ?? ''))) {
      throw new SilentStop('请填写已检查隐私设置的豆瓣个人主页 ID / URL，并确认目标豆列。');
    }
    if (!['pilot', 'batch'].includes(mode) || (mode === 'batch' && tested !== true)) {
      throw new SilentStop('批量写入前须实际检查同一账户、当前网页版的单条添加未产生动态。');
    }
    this.permit = Object.freeze({ owner: account, target: String(target), mode, at: this.now(), evidence: 'user-attested' });
    return this.permit;
  }

  checkBinding(owner, target) {
    const p = this.permit;
    if (p && (owner !== p.owner || String(target) !== p.target)) {
      throw new SilentStop('静默确认账户或目标不匹配；未发送本次写入。');
    }
  }

  check(owner, target) {
    const p = this.permit;
    const t = this.now();
    if (!p || !Number.isFinite(t) || t < p.at || t - p.at >= this.maxAge) {
      throw new SilentStop('静默导入确认缺失或已过期；请重新检查设置。');
    }
    this.checkBinding(owner, target);
    if (p.mode === 'pilot' && this.attempts >= 1) {
      throw new SilentStop('单条试运行额度已用完；请手动查看动态，未授权下一条。');
    }
    return p;
  }

  consume(owner, target) {
    this.check(owner, target);
    this.attempts++;
  }
}

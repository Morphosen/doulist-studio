// Local courtesy budget. Counts deliberate actions, NOT underlying HTTP requests.
// No background timers, probing, retries, shared cache, or traffic sent by this module.
export const TRAFFIC_KEY = 'doulist-traffic-v1';
export const LIMIT = 800;
export const WRITE_LIMIT = 240;
export const DAY = 86400000;

export class TrafficStop extends Error {
  constructor(message, until = 0) {
    super(message);
    this.name = 'TrafficStop';
    this.trafficStop = true;
    this.notSent = true;
    if (until) this.cooldownUntil = until;
  }
}

export function quietHours(now) {
  const minute = Math.floor((now + 8 * 3600000) / 60000) % 1440;
  return minute >= 1435 || minute < 15;
}

const validTimes = a =>
  Array.isArray(a) && a.every((t, i) => Number.isFinite(t) && t >= 0 && (i === 0 || t >= a[i - 1]));

const RESTRICTED_RE = /HTTP (?:403|429)|验证码|访问限制|访问异常|频率限制|操作过于频繁|请求过于频繁|安全验证|Too Many Requests|Forbidden/i;
const LOGIN_RE = /^(需要登录豆瓣|未识别登录账户|未登录|需登录)(?:[，：；。\s]|$)/;
const READ_RETRY_WINDOW = 5 * 60 * 1000;

export class TrafficGate {
  constructor({
    read,
    write,
    now = Date.now,
    sleep = ms => new Promise(r => setTimeout(r, ms)),
    random = Math.random,
    authorize = () => false,
    paused = () => false,
    onStatus = () => {},
    limit = LIMIT,
    writeLimit,
    quiet = quietHours,
    initialJitter = 30000,
    minSpacing = 2500,
    jitter = 1500,
    dialogSpacing = 600,
    dialogJitter = 400,
    writeMinSpacing = 5000,
    writeJitter = 3000,
    commitPause = 1200,
    commitPauseJitter = 800,
    baseCooldown = 180000,
    maxCooldown = 1800000,
    cooldownJitter = 60000,
  } = {}) {
    const resolvedWriteLimit = writeLimit ?? (limit < WRITE_LIMIT ? limit : WRITE_LIMIT);
    Object.assign(this, {
      read,
      write,
      now,
      sleep,
      random,
      authorize,
      paused,
      onStatus,
      limit,
      writeLimit: resolvedWriteLimit,
      quiet,
      initialJitter,
      minSpacing,
      jitter,
      dialogSpacing,
      dialogJitter,
      writeMinSpacing,
      writeJitter,
      commitPause,
      commitPauseJitter,
      baseCooldown,
      maxCooldown,
      cooldownJitter,
    });
    this.allowed = false;
    this.first = true;
    this.tail = Promise.resolve();
    this.metrics = { navigation: 0, dialog: 0, commit: 0, stops: 0 };
  }

  async state() {
    const x = await this.read();
    if (x == null) {
      return { times: [], next: 0, commitTimes: [], commitNext: 0, until: 0, failures: 0, lastFault: 0 };
    }
    if (
      !validTimes(x.times) ||
      !['next', 'until', 'failures', 'lastFault'].every(k => Number.isFinite(x[k]) && x[k] >= 0) ||
      (x.commitTimes !== undefined && !validTimes(x.commitTimes)) ||
      (x.commitNext !== undefined && !(Number.isFinite(x.commitNext) && x.commitNext >= 0))
    ) {
      throw new TrafficStop('访问预算记录损坏，停止自动访问');
    }
    if ((x.readRetryTimes !== undefined && !validTimes(x.readRetryTimes)) ||
        (x.readFailures !== undefined && (!Number.isSafeInteger(x.readFailures) || x.readFailures < 0))) {
      throw new TrafficStop('读取重试记录损坏，停止自动访问');
    }
    return { ...x, commitTimes: x.commitTimes || [], commitNext: x.commitNext || 0 };
  }

  check(s, t, kind = 'navigation') {
    if (this.paused()) throw new TrafficStop('用户暂停，尚未发送本次操作');
    if (this.quiet(t)) throw new TrafficStop('北京时间 23:55–00:15 为保护性停机窗口，请稍后手动恢复');
    if (s.until > t) {
      throw new TrafficStop(
        `保护性冷却至 ${new Date(s.until).toLocaleString()}（剩余 ${Math.ceil((s.until - t) / 1000)} 秒）；不会自动重试`,
        s.until
      );
    }
    if (s.times.some(x => x > t) || s.commitTimes.some(x => x > t)) {
      throw new TrafficStop('系统时间异常，停止访问');
    }
    s.times = s.times.filter(x => x > t - DAY);
    s.commitTimes = s.commitTimes.filter(x => x > t - DAY);
    if (kind === 'navigation' && s.times.length >= this.limit) {
      throw new TrafficStop(
        `滚动24小时读取预算已用完（上限 ${this.limit} 次）；最早可恢复 ${new Date(s.times[0] + DAY).toLocaleString()}`
      );
    }
    if (kind === 'commit' && s.commitTimes.length >= this.writeLimit) {
      throw new TrafficStop(
        `滚动24小时写入提交预算已用完（上限 ${this.writeLimit} 次）；最早可恢复 ${new Date(s.commitTimes[0] + DAY).toLocaleString()}`
      );
    }
  }

  before(kind) {
    const task = this.tail.catch(() => {}).then(() => this._before(kind));
    this.tail = task;
    return task;
  }

  async _waitWindow(delay) {
    if (delay <= 0) return;
    let left = delay;
    while (left > 0) {
      if (this.paused()) throw new TrafficStop('用户暂停，尚未发送本次操作');
      if (this.quiet(this.now())) throw new TrafficStop('北京时间 23:55–00:15 为保护性停机窗口，请稍后手动恢复');
      this.onStatus('限速倒计时：还剩 ' + Math.ceil(left / 1000) + ' 秒');
      const step = Math.min(1000, left);
      await this.sleep(step);
      left -= step;
    }
  }

  async _before(kind) {
    try {
      if (!['navigation', 'dialog', 'commit'].includes(kind)) throw new TrafficStop('未知访问类型');
      if (!this.allowed) {
        if (!(await this.authorize())) throw new TrafficStop('未确认获得豆瓣相应授权；仅离线可用');
        this.allowed = true;
      }
      let s = await this.state();
      let t = this.now();
      this.check(s, t, kind);

      if (kind === 'dialog') {
        const delay = Math.max(
          0,
          this.dialogSpacing + (this.dialogJitter > 0 ? Math.floor(this.random() * this.dialogJitter) : 0)
        );
        await this._waitWindow(delay);
        s = await this.state();
        t = this.now();
        this.check(s, t, 'dialog');
        this.first = false;
        this.metrics.dialog++;
        return;
      }

      const startDelay = this.first && this.initialJitter > 0 ? Math.floor(this.random() * this.initialJitter) : 0;
      const stepPause =
        kind === 'commit'
          ? this.commitPause + (this.commitPauseJitter > 0 ? Math.floor(this.random() * this.commitPauseJitter) : 0)
          : 0;
      const delay =
        kind === 'commit'
          ? Math.max(startDelay, s.next - t, s.commitNext - t, stepPause, 0)
          : Math.max(startDelay, s.next - t, 0);

      await this._waitWindow(delay);
      s = await this.state();
      t = this.now();
      this.check(s, t, kind);
      if (s.next > t || (kind === 'commit' && s.commitNext > t)) {
        throw new TrafficStop('尚未达到下一次访问时间');
      }

      const navNext = t + this.minSpacing + (this.jitter > 0 ? Math.floor(this.random() * this.jitter) : 0);
      if (kind === 'commit') {
        s.commitTimes.push(t);
        s.next = Math.max(s.next, navNext);
        s.commitNext = t + this.writeMinSpacing + (this.writeJitter > 0 ? Math.floor(this.random() * this.writeJitter) : 0);
      } else {
        s.times.push(t);
        s.next = navNext;
      }
      await this.write(s);

      if (this.paused() || this.quiet(this.now())) {
        throw new TrafficStop('已保存预算，但发送前进入暂停或保护窗口；本次不发送');
      }
      this.first = false;
      this.metrics[kind]++;
    } catch (e) {
      this.metrics.stops++;
      if (e.trafficStop) throw e;
      throw new TrafficStop('无法安全保存访问预算：' + String(e.message || e));
    }
  }

  async fault(reason = '') {
    const detail = typeof reason === 'object' && reason !== null ? reason : {};
    const text = String(detail.message || reason);
    const restricted = detail.code === 'restricted' || [403, 429].includes(detail.responseStatus) || RESTRICTED_RE.test(text);
    if (!restricted && (detail.code === 'login' || LOGIN_RE.test(text) ||
        (detail.phase === 'search' && ['offline', 'tab-closed', 'not-sent'].includes(detail.code)))) return;

    const task = this.tail
      .catch(() => {})
      .then(async () => {
        const s = await this.state();
        const t = this.now();
        if (!restricted && detail.phase === 'search' && detail.code === 'read-timeout' &&
            Number.isInteger(detail.responseStatus) && detail.responseStatus >= 200 && detail.responseStatus < 300) {
          s.readFailures = Math.min(4, (s.readFailures || 0) + 1);
          await this.write(s);
          return;
        }
        s.failures = t - s.lastFault < DAY ? Math.min(4, s.failures + 1) : 1;
        s.lastFault = t;
        const span = restricted ? DAY : Math.min(this.maxCooldown, this.baseCooldown * 2 ** (s.failures - 1));
        const jitterMs = this.cooldownJitter > 0 ? Math.floor(this.random() * this.cooldownJitter) : 0;
        s.until = Math.max(s.until, t + span + jitterMs);
        await this.write(s);
      });
    this.tail = task;
    try {
      await task;
    } catch {
      this.allowed = false;
      this.authorize = () => false;
      const stop = new TrafficStop('无法保存冷却状态；本次会话已禁止自动访问');
      stop.notSent = false;
      throw stop;
    }
  }

  reserveReadRetry() {
    const task = this.tail.catch(() => {}).then(async () => {
      const s = await this.state();
      const t = this.now();
      this.check(s, t);
      const recent = (s.readRetryTimes || []).filter(time => time > t - READ_RETRY_WINDOW && time <= t);
      if (recent.length >= 3 || s.readFailures > 2) return false;
      s.readRetryTimes = [...recent, t];
      await this.write(s);
      return true;
    });
    this.tail = task;
    return task;
  }

  readSucceeded() {
    const task = this.tail.catch(() => {}).then(async () => {
      const s = await this.state();
      if (s.readFailures) await this.write({ ...s, readFailures: 0 });
    });
    this.tail = task;
    return task;
  }

  async cooldownUntil() {
    try {
      const s = await this.state();
      return s.until > this.now() ? s.until : 0;
    } catch {
      return 0;
    }
  }

  async usage() {
    try {
      const s = await this.state();
      const t = this.now();
      return {
        read: s.times.filter(x => x > t - DAY && x <= t).length,
        readLimit: this.limit,
        write: s.commitTimes.filter(x => x > t - DAY && x <= t).length,
        writeLimit: this.writeLimit,
      };
    } catch {
      return { read: 0, readLimit: this.limit, write: 0, writeLimit: this.writeLimit };
    }
  }
}

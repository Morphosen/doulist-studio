// Persist intent BEFORE mutating. Never replay ambiguous outcomes automatically.
export async function runQueue(job, adapter, save, { paused = () => false, delay = async () => {}, maxWrites = Infinity } = {}) {
  const persist = async (...args) => {
    try {
      await save(...args);
    } catch (e) {
      throw Object.assign(Error(String(e.message || e)), { storageStop: true });
    }
  };
  if (maxWrites !== Infinity && (!Number.isSafeInteger(maxWrites) || maxWrites < 1)) throw Error('invalid maxWrites');
  let writes = 0;

  for (const [itemIndex, item] of job.items.entries()) {
    if (paused() || writes >= maxWrites) break;
    if (['verified', 'existing'].includes(item.state)) continue;
    if (['sending', 'uncertain', 'submitted'].includes(item.state)) {
      try {
        const v = await adapter.contains(job.target, item.id);
        if (v === 'present') {
          item.state = 'verified';
          item.message = '恢复核验：已存在（备注未核验）';
        } else {
          item.state = 'uncertain';
          item.message = '上次可能已经写入；未能证明存在，禁止自动重发';
        }
      } catch (e) {
        if (e.storageStop) throw e;
        item.state = 'uncertain';
        item.message = String(e.message || e);
        if (e.trafficStop || e.networkHalt) {
          await persist(job, { itemIndex });
          throw e;
        }
      }
      await persist(job, { itemIndex });
      if (item.state === 'uncertain') break;
      continue;
    }

    if (item.state === 'failed') break;
    if (item.state !== 'pending') throw Error('无法识别的队列状态；禁止发送');

    let sent = false;
    try {
      const v = await (adapter.before ? adapter.before(job.target, item.id) : adapter.contains(job.target, item.id));
      if (v === 'present') {
        item.state = 'existing';
        item.message = '已存在，未修改原备注';
        await persist(job, { itemIndex });
        continue;
      }
      if (v !== 'absent') throw Error('无法确认豆列成员状态，禁止写入');
      if (paused()) break;

      // Preparation is read-only (opens a native dialog). Persist intent immediately before the actual click.
      const split = typeof adapter.prepare === 'function' && typeof adapter.commit === 'function';
      if (split) {
        await adapter.prepare(job.target, item);
        if (paused()) break;
      }
      item.state = 'sending';
      item.attempts++;
      item.message = '写入意图已记录';
      await persist(job, { itemIndex });
      sent = true;

      if (paused()) {
        item.state = 'pending';
        item.attempts--;
        item.message = '发送前暂停';
        await persist(job, { itemIndex });
        break;
      }

      const markSubmitted = async () => {
        if (item.state === 'submitted') return;
        item.state = 'submitted';
        item.message = '已点击提交，等待豆列核验';
        await persist(job, { itemIndex });
      };
      writes++;
      if (split) await adapter.commit(job.target, item, { onClick: markSubmitted });
      else await adapter.add(job.target, item);
      await markSubmitted();
      await delay();

      const after = await (adapter.after
        ? adapter.after(job.target, item.id)
        : adapter.verifyMember
          ? adapter.verifyMember(job.target, item.id)
          : adapter.contains(job.target, item.id));
      item.state = after === 'present' ? 'verified' : 'uncertain';
      item.message = after === 'present' ? '豆列成员已核验（备注未核验）' : '提交后未找到条目，禁止自动重发';
      await persist(job, { itemIndex });
      if (item.state === 'uncertain') break;
    } catch (e) {
      if (e.storageStop) throw e;
      const withdrawn = sent && item.state === 'sending' && e.notSent === true;
      if (withdrawn) item.attempts--;
      item.state = (!sent && (e.trafficStop || e.networkHalt)) || withdrawn ? 'pending' : sent ? 'uncertain' : 'failed';
      item.message = String(e.message || e);
      await persist(job, { itemIndex });
      if (e.trafficStop || e.networkHalt || e.identityStop) throw e;
      break;
    }
    await delay();
  }
  return job;
}

export async function verifyQueue(job, adapter, save, { paused = () => false, delay = async () => {} } = {}) {
  const persist = async (...args) => {
    try {
      await save(...args);
    } catch (e) {
      throw Object.assign(Error(String(e.message || e)), { storageStop: true });
    }
  };
  const startedAt = new Date().toISOString();
  job.verification = { startedAt, complete: false, checked: 0 };
  await persist(job);

  for (const [itemIndex, i] of job.items.entries()) {
    if (paused()) break;
    try {
      const v = await adapter.contains(job.target, i.id);
      i.observation = { at: new Date().toISOString(), result: v, round: startedAt };
      if (v === 'present') {
        i.state = ['pending', 'existing'].includes(i.state) ? 'existing' : 'verified';
        i.message = '当前成员已核验（备注未核验）';
      } else if (v === 'absent' && ['verified', 'existing', 'sending', 'submitted', 'uncertain'].includes(i.state)) {
        i.state = 'uncertain';
        i.message = '当前未找到，需人工核实';
      } else if (v === 'unknown') {
        if (['verified', 'existing', 'sending', 'submitted'].includes(i.state)) i.state = 'uncertain';
        i.message = '无法核验当前成员状态';
      }
      job.verification.checked++;
      await persist(job, { itemIndex });
    } catch (e) {
      if (e.storageStop) throw e;
      i.observation = { at: new Date().toISOString(), result: 'unknown', round: startedAt };
      if (['verified', 'existing', 'sending', 'submitted'].includes(i.state)) i.state = 'uncertain';
      i.message = String(e.message || e);
      await persist(job, { itemIndex });
      if (e.trafficStop || e.networkHalt) throw e;
      break;
    }
    await delay();
  }
  job.verification.complete = job.verification.checked === job.items.length;
  await persist(job);
  return job;
}

// Manual attestation that a past submission is no longer in flight. Read-only observation, never a resend.
export function settleCollection(job, s, id) {
  if (
    job.policy === 'ranked' ||
    !s?.complete ||
    !s.owner ||
    !job.owner ||
    s.owner !== job.owner ||
    (s.target && s.target !== job.target) ||
    !Array.isArray(s.ids) ||
    new Set(s.ids).size !== s.ids.length
  ) {
    throw Error('无法证明目标及账户的完整快照');
  }
  const i = job.items.find(x => x.id === id);
  if (!i || !['sending', 'submitted', 'uncertain'].includes(i.state)) throw Error('不是待结清的操作');
  const present = s.ids.includes(id);
  i.state = present ? 'verified' : 'failed';
  i.observation = { at: new Date().toISOString(), result: present ? 'present' : 'absent', source: 'manual-settlement' };
  i.message = present ? '用户确认原操作结束；观察到成员存在' : '用户确认原操作结束；观察到成员不存在，未授权重发';
  return i;
}

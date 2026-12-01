const validCount = n => Number.isSafeInteger(n) && n >= 0;

export function ratingEvidence(candidate) {
  if (candidate.ratingState === 'low-or-none') return { state: 'low-or-none', count: null };
  if (candidate.ratingState === 'missing') return { state: 'missing', count: null };
  const count = candidate.ratingState === 'exact' || !Object.hasOwn(candidate, 'groupRatingCount')
    ? candidate.ratingCount
    : candidate.groupRatingCount;
  return validCount(count) ? { state: 'exact', count } : { state: 'missing', count: null };
}

// Only called with materially competing candidates in the same preference tier.
export function canonicalPick(peers, {albumReason = ''} = {}) {
  const group = peers[0].versionGroup;
  const sameGroup = !!group && peers.every(c => c.versionGroup === group);
  if (peers.some(c => c.groupConflict) || (!sameGroup && !albumReason)) {
    return { code: 'independent-rivals', reason: '存在未确认同组的同层竞争条目，请人工核对' };
  }
  if (peers.some(c => c.groupComplete === false)) {
    return { code: 'incomplete-group', reason: '版本组仍有未核实的竞争条目，请人工核对' };
  }
  const entries = peers.map(candidate => ({ candidate, ...ratingEvidence(candidate) }));
  if (entries.some(e => e.state === 'missing')) {
    return { code: 'rating-missing', reason: '同层版本有评价人数未知，请人工核对' };
  }
  const exact = entries.filter(e => e.state === 'exact').sort((a, b) => b.count - a.count);
  const [winner, second] = exact;
  if (!winner) return { code: 'ratings-low', reason: '同层版本均暂无足够评分，按已知听过人数展示' };
  if (second ? winner.count < 100 || winner.count < 2 * second.count : winner.count < 50) {
    return { code: 'ratings-inconclusive', reason: '同层版本的评价人数优势不足，请人工核对' };
  }
  if (winner.candidate.source === 'detail' && entries.some(e =>
    e.state === 'low-or-none' && e.candidate.source === 'detail' && e.candidate.listenedCount > winner.count
  )) {
    return { code: 'rating-lock', reason: '同层暂无评分条目的听过人数更高，请人工核对' };
  }
  if (!sameGroup) {
    const comparison = second ? `次位 ${second.count} 人` : '其余同层条目暂无足够评分';
    return { candidate: winner.candidate, code: 'album-representative',
      reason: `${albumReason}。代表条目 ${winner.count} 人评价，${comparison}` };
  }
  const reason = second
    ? `同一版本组同层：${winner.count} 人评价，次位 ${second.count} 人，占已知评价的 ${(100 * winner.count / exact.reduce((n, e) => n + e.count, 0)).toFixed(1)}%`
    : `同一版本组同层：${winner.count} 人评价，其余条目暂无足够评分`;
  return { candidate: winner.candidate, code: 'canonical-version', reason };
}

// Popularity is a tie-breaker within a verified release family, not an identity score.
const RELEASE_QUALIFIER = /\b(?:deluxe|remaster(?:ed)?|anniversary|expanded|reissue|collector'?s edition|vinyl|live|remix|single|ep)\b|豪华|豪華|重制|重製|复刻|復刻|现场|現場|黑胶|黑膠|单曲|單曲/i;
const PROHIBITED_ALBUM_TYPE = /单曲|單曲|视频|視頻|选集|選集|精选|精選|\b(?:single|ep|compilation|video)\b/i;

export function canonicalPick(row, candidates, exactNorm, aliasEqual, aliases = {}) {
  if (row.parseIssue || row.url || String(row.edition || '').trim() || RELEASE_QUALIFIER.test(row.title)) {
    return null;
  }
  if (candidates.some(c => c.groupConflict)) return null;

  const titleOK = c => [c.title, ...(c.titleAliases || [])].some(t => exactNorm(t) === exactNorm(row.title));
  const artistOK = c => [c.artist, ...(c.artistAliases || [])].some(a => aliasEqual(row.artist, a, aliases));

  for (const group of new Set(candidates.map(c => c.versionGroup).filter(Boolean))) {
    const family = candidates.filter(c => c.versionGroup === group);
    if (family.length < 2 || family.some(c => !c.groupComplete || !Number.isSafeInteger(c.groupRatingCount) || c.groupRatingCount < 0)) {
      continue;
    }
    // A competing identity outside the site group must not be silently suppressed.
    if (candidates.some(c => c.versionGroup !== group && c.rankScore >= 70)) continue;

    const sorted = [...family].sort((a, b) => b.groupRatingCount - a.groupRatingCount);
    const [winner, second] = sorted;
    const total = sorted.reduce((n, c) => n + c.groupRatingCount, 0);

    if (family.some(c => c.groupConflict || (c.source === 'detail' && c.rankScore < 70))) continue;
    if (
      !(winner.eligible || winner.groupEligible) ||
      winner.source !== 'detail' ||
      !titleOK(winner) ||
      !artistOK(winner) ||
      !winner.albumType ||
      !winner.edition ||
      !winner.year ||
      (row.year && row.year !== winner.year)
    ) {
      continue;
    }
    if (PROHIBITED_ALBUM_TYPE.test(winner.albumType) || winner.editionWarning) continue;
    if (winner.groupRatingCount < 100 || winner.groupRatingCount < 5 * second.groupRatingCount || winner.groupRatingCount < 0.75 * total) {
      continue;
    }

    return {
      id: winner.id,
      reason: `同一版本组：${winner.groupRatingCount} 人评价，次位 ${second.groupRatingCount} 人，占 ${(100 * winner.groupRatingCount / total).toFixed(1)}%`,
    };
  }
  return null;
}

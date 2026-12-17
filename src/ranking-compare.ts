/**
 * Tie-breaker rule: Oldest date first (earliest timestamp / original rank).
 * Visible parameters decide rank first; invisible parameters are never used.
 */
export function compareScoreRanking(A: any, B: any): number {
  let altA = typeof A.alt === 'number' ? A.alt : 0;
  let altB = typeof B.alt === 'number' ? B.alt : 0;
  if (altB !== altA) return altB - altA;

  let coinDiff = (B.coins || 0) - (A.coins || 0);
  if (coinDiff !== 0) return coinDiff;

  let tsA = (typeof A.ts === 'number' && A.ts > 0) ? A.ts : ((typeof A.timestamp === 'number' && A.timestamp > 0) ? A.timestamp : 0);
  let tsB = (typeof B.ts === 'number' && B.ts > 0) ? B.ts : ((typeof B.timestamp === 'number' && B.timestamp > 0) ? B.timestamp : 0);
  if (tsA > 0 && tsB > 0) {
    if (tsA !== tsB) return tsA - tsB;
  } else if (tsA === 0 && tsB > 0) {
    return -1;
  } else if (tsA > 0 && tsB === 0) {
    return 1;
  }

  let rA = (typeof A._originalRank === 'number') ? A._originalRank : (typeof A.rank === 'number' ? A.rank : 999999);
  let rB = (typeof B._originalRank === 'number') ? B._originalRank : (typeof B.rank === 'number' ? B.rank : 999999);
  return rA - rB;
}

export function compareTARanking(A: any, B: any): number {
  let tA = (typeof A.time === 'number' && A.time > 0) ? A.time : (typeof A.t === 'number' && A.t > 0 ? A.t : 99999999);
  let tB = (typeof B.time === 'number' && B.time > 0) ? B.time : (typeof B.t === 'number' && B.t > 0 ? B.t : 99999999);

  // Normalize to milliseconds if needed
  let msA = tA < 1000 ? tA * 1000 : tA;
  let msB = tB < 1000 ? tB * 1000 : tB;

  // Compare by 1/100th second (centisecond, matching the m:ss.cc UI display)
  let cA = Math.floor(msA / 10);
  let cB = Math.floor(msB / 10);
  if (cA !== cB) return cA - cB;

  // Exact tie at 1/100th second -> first-come-first-served (oldest date first)
  let tsA = (typeof A.ts === 'number' && A.ts > 0) ? A.ts : ((typeof A.timestamp === 'number' && A.timestamp > 0) ? A.timestamp : 0);
  let tsB = (typeof B.ts === 'number' && B.ts > 0) ? B.ts : ((typeof B.timestamp === 'number' && B.timestamp > 0) ? B.timestamp : 0);
  if (tsA > 0 && tsB > 0) {
    if (tsA !== tsB) return tsA - tsB;
  } else if (tsA === 0 && tsB > 0) {
    return -1;
  } else if (tsA > 0 && tsB === 0) {
    return 1;
  }

  let rA = (typeof A._originalRank === 'number') ? A._originalRank : (typeof A.rank === 'number' ? A.rank : 999999);
  let rB = (typeof B._originalRank === 'number') ? B._originalRank : (typeof B.rank === 'number' ? B.rank : 999999);
  return rA - rB;
}

/**
 * Display-only cleanup of the public leaderboards. Records stay on LootLocker untouched;
 * remove an entry from these lists to show it again.
 *
 * Audited 2026-10-05 against the live hct2 / tatk boards.
 */

/** Leftover test entries (TestClearPlayer, TEST B2 x2, the owner's dev preview accounts JPN XU / 0M / 6N / IS, incl. the re-created JPN 6N 63595435). */
export const HIDDEN_MEMBER_IDS = new Set<string>([
  '63551639',
  '63582745',
  '63582746',
  '63566652',
  '63568691',
  '63572287',
  '63598365',
  '63595435',
]);

/**
 * Accounts proven to belong to the same player: consecutive member IDs (two accounts created at
 * once by the old duplicate-PID bug) or byte-identical records (the same run sent by two accounts),
 * plus confirmed rescues and likely resets (see below). Matched by member ID, never by name, so other players who happen to
 * share a "LANG XX" name are not affected.
 */
export const SAME_PLAYER_GROUPS: string[][] = [
  ['63103831', '63103832'], // ENG EK
  ['63255448', '63255449', '63497262'], // JPN KA
  ['63094426', '63094427'], // JPN XN
  ['63534284', '63590557', '63616356', '63718778', '64073968', '64081725', '64184713', '64217103', '64252943'], // JPN YN (rescued 2026-10-04, 2026-10-11, 2026-11-04, 2026-11-19, 2026-12-06; auto-rescued 2026-12-11, 2026-12-18)
  ['63103795', '64253540'], // JPN WW (rescued 2026-12-20; 64253540 was JPN J4 until the rescue renames it)
  ['63107322', '63107323'], // LTU 2Z
  ['63092207', '63092208'], // LTU 5D
  ['63190254', '63190255'], // LTU 6F
  ['63094330', '63094331'], // LTU DB
  ['63092137', '63092138'], // LTU KR
  ['63090777', '63090778'], // LTU TT
  ['63095017', '63095018'], // LTU VT
  ['63563696', '63567303'], // RUS 06
  ['63171213', '63171214'], // SPA AJ
  ['63552005', '63553365'], // USA 0D
  ['63570276', '63571619'], // USA 5P
  ['63416138', '63416139'], // USA 8S
  ['63552966', '63588577'], // USA BB
  ['63554125', '63556439', '63556506', '63562808', '63562847', '63571083', '63571548'], // USA BK (7 accounts, sequential resets 09-22..09-27)
  ['63104206', '63104207'], // USA GO
  ['63548993', '63551351'], // USA H6
  ['63553267', '63553334'], // USA IL
  // Re-audited 2026-10-06 incl. the coin board (strict proof only: byte-identical metadata,
  // same-name accounts created within 2s, or the same run re-sent with an identical sig).
  ['63103818', '63103819'], // SPA 2U
  ['63137749', '63153454'], // USA 27
  ['63138800', '63138801'], // ENG D3
  ['63178299', '63178300', '63188734'], // ENG MK
  ['63188442', '63188443'], // LTU ZL
  ['63251785', '63251786'], // JPN 2U
  ['63256660', '63256761'], // JPN 64 / JPN W6
  ['63270260', '63270261'], // BRA EA
  ['63285361', '63285362'], // SPA Y9
  ['63485177', '63485178'], // USA EJ / (no name)
  ['63522615', '63522616'], // BRA MB
  ['63551923', '63551930'], // USA X3
  ['63552078', '63552081'], // USA 77
  ['63552200', '63552369'], // USA 9V
  ['63571184', '63571221', '64166808'], // USA PY (+ likely reset 2026-12-02)
  ['63579136', '63579143'], // USA SN
  ['63168546', '63683204'], // RUS BK / RUS 1M (identical 99,048m record, new account flagged d; 2026-11-04 audit)
  // Likely resets (data wipe -> new account): same name, accounts used one after another with no
  // overlapping activity. Not strictly proven; merged on the owner's call ("when in doubt, merge").
  ['63539781', '63551410'], // JPN T_
  ['63550926', '63550932'], // USA 39
  ['63571182', '63571193'], // USA UT
  ['63552025', '63552055'], // USA 7J
  ['63415006', '63415015', '63416921'], // USA JF
  // 2026-12-06 audit: iOS Safari wipes (new PID with nothing left on the device), used one after another.
  ['63565812', '64134165', '64186035'], // USA LK
  ['63601718', '63809457'], // USA JJ
];

/**
 * Players whose data is restored automatically (see autoRescue in lootlocker.ts) and whose accounts are
 * all merged on the boards by name, because their browser keeps wiping its storage.
 */
export const AUTO_RESCUE_NAMES = ['JPN YN', 'JPN WW'];

/** Names of players hit by the old duplication bug: their same-name rows are always merged (see deduplicate step in lootlocker.ts). */
export const MANUAL_DEDUP_NAMES = ["SWE SD","USA JW","LTU RJ","JPN SH","LTU EE","SPA Y9","USA 27","JPN 05"];

const groupOf = new Map<string, number>();
SAME_PLAYER_GROUPS.forEach((ids, g) => ids.forEach(id => groupOf.set(id, g)));
const nameGroupOf = new Map<string, number>();
AUTO_RESCUE_NAMES.forEach((name, i) => nameGroupOf.set(name, SAME_PLAYER_GROUPS.length + i));

// The name group wins over the ID group: otherwise a listed ID of the same player (SAME_PLAYER_GROUPS)
// and an unlisted new account would sit in two groups and both stay on the board.
// An ID group with at least one row in a name group joins that name group (`link`), so an account of
// the group that still has another name (e.g. JPN WW's 64253540 before its rename from JPN J4) merges too.
function groupFor(item: { id: any; n?: any }, link: Map<number, number>): number | undefined {
  const ng = nameGroupOf.get(item.n);
  if (ng !== undefined) return ng;
  const g = groupOf.get(String(item.id));
  return g === undefined ? undefined : (link.get(g) ?? g);
}

function linkIdGroupsToNames(items: { id: any; n?: any }[]): Map<number, number> {
  const link = new Map<number, number>();
  for (const item of items) {
    const ng = nameGroupOf.get(item.n);
    const g = groupOf.get(String(item.id));
    if (ng !== undefined && g !== undefined && !HIDDEN_MEMBER_IDS.has(String(item.id))) link.set(g, ng);
  }
  return link;
}

/**
 * Drops hidden entries and keeps one row per same-player group (listed member IDs, plus every entry named in AUTO_RESCUE_NAMES): the best record by `compare`.
 * When the records are equal (`sameRecord`), the newest account wins, since that is the one the
 * player is using now (so their row is still highlighted as "me").
 */
export function cleanupLeaderboard<T extends { id: any; n?: any }>(
  items: T[],
  compare: (a: T, b: T) => number,
  sameRecord: (a: T, b: T) => boolean,
): T[] {
  const bestInGroup = new Map<number, T>();
  const link = linkIdGroupsToNames(items);
  for (const item of items) {
    const id = String(item.id);
    if (HIDDEN_MEMBER_IDS.has(id)) continue;
    const g = groupFor(item, link);
    if (g === undefined) continue;
    const cur = bestInGroup.get(g);
    if (!cur) {
      bestInGroup.set(g, item);
    } else if (sameRecord(item, cur)) {
      if (Number(item.id) > Number(cur.id)) bestInGroup.set(g, item);
    } else if (compare(item, cur) < 0) {
      bestInGroup.set(g, item);
    }
  }
  return items.filter(item => {
    const id = String(item.id);
    if (HIDDEN_MEMBER_IDS.has(id)) return false;
    const g = groupFor(item, link);
    return g === undefined || bestInGroup.get(g) === item;
  });
}

import { cleanupLeaderboard, HIDDEN_MEMBER_IDS, SAME_PLAYER_GROUPS, AUTO_RESCUE_NAMES, MANUAL_DEDUP_NAMES } from '../src/leaderboard-cleanup';
import { compareScoreRanking, compareTARanking } from '../src/ranking-compare';

export interface RawItem { member_id: any; rank?: number; score?: number; player?: { name?: string } | null; metadata?: string | null }
export interface Row { id: string; n: string; alt: number; coins: number; time: number; ts: number; d: boolean; rank?: number; [k: string]: any }
export interface FindingRow { id: string; rank: number; alt: number; coins: number; time: number; ts: number }
export interface Finding { kind: string; name: string; ids: string[]; rows: FindingRow[] }
export type Status = 'ok' | 'suspect' | 'duplicate' | 'error';
export interface BoardResult { rawCount: number; shownCount: number; duplicates: Finding[]; suspects: Finding[]; unlistedAutoRescueIds: { name: string; ids: string[] }[] }
export interface CheckResult { checkedAt: string; appVersion: string; status: Status; error?: string; boards: { height: BoardResult; ta: BoardResult } }

const sameHeight = (a: any, b: any) => a.alt === b.alt && a.coins === b.coins;
const sameTA = (a: any, b: any) => Math.floor(a.time / 10) === Math.floor(b.time / 10);

function parseMeta(i: RawItem): any {
  try { return i.metadata ? JSON.parse(i.metadata) : null; } catch { return null; }
}

/** Map raw HEIGHT list items like the game (without physical validation). */
export function mapHeight(items: RawItem[]): Row[] {
  const out: Row[] = [];
  for (const i of items) {
    const m = parseMeta(i);
    if (!m) continue;
    const alt = typeof m.alt === 'number' && m.alt > 0 ? m.alt : 0;
    if (alt <= 0) continue;
    const coins = typeof m.coins === 'number' && m.coins >= 0 ? m.coins : 0;
    const time = typeof m.time === 'number' && m.time > 0 ? m.time : (typeof m.t === 'number' ? (m.t > 86400 ? m.t : m.t * 1000) : 0);
    const n = i.player?.name ? i.player.name : '???';
    out.push({ id: String(i.member_id), _originalRank: i.rank, alt, coins, lang: m.lang || '---', n, t: time, time, ts: typeof m.ts === 'number' ? m.ts : 0, d: !!m.d || MANUAL_DEDUP_NAMES.includes(n) });
  }
  return out;
}

/** Map raw TA list items like the game (without physical validation). */
export function mapTA(items: RawItem[]): Row[] {
  const out: Row[] = [];
  for (const i of items) {
    const m = parseMeta(i);
    const raw = i.score;
    const ms = typeof raw === 'number' ? (raw > 500000000 ? 1000000000 - raw : raw) : 0;
    if (!(ms > 0 && ms < 86400000)) continue;
    const n = i.player?.name ? i.player.name : '???';
    out.push({ id: String(i.member_id), _originalRank: i.rank, alt: m && typeof m.alt === 'number' ? m.alt : 144000, coins: m && typeof m.coins === 'number' ? m.coins : 0, lang: m && m.lang ? m.lang : '---', n, t: ms, time: ms, ts: m && typeof m.ts === 'number' ? m.ts : 0, d: (m && !!m.d) || MANUAL_DEDUP_NAMES.includes(n) });
  }
  return out;
}

/** The game's name dedupe: same name merges into the better row when either is flagged d. */
export function dedupeByName(items: Row[], compare: (a: any, b: any) => number): Row[] {
  const merged: Row[] = [];
  for (const it of items) {
    let dup = false;
    for (const ex of merged) {
      if (it.n === ex.n && (it.d || ex.d)) {
        dup = true;
        if (compare(it, ex) < 0) Object.assign(ex, it);
        ex.d = true;
        break;
      }
    }
    if (!dup) merged.push({ ...it });
  }
  return merged;
}

/** Full display pipeline: cleanup, name dedupe, sort, 1-based rank. */
export function displayRows(mapped: Row[], board: 'height' | 'ta'): Row[] {
  const cmp = board === 'height' ? compareScoreRanking : compareTARanking;
  const same = board === 'height' ? sameHeight : sameTA;
  let rows = cleanupLeaderboard(mapped.map(r => ({ ...r })), cmp, same);
  rows = dedupeByName(rows, cmp);
  rows.sort(cmp);
  rows.forEach((r, idx) => { r.rank = idx + 1; });
  return rows;
}

const toFR = (r: Row): FindingRow => ({ id: String(r.id), rank: r.rank ?? 0, alt: r.alt, coins: r.coins, time: r.time, ts: r.ts });
const finding = (kind: string, name: string, rows: Row[]): Finding => ({ kind, name, ids: rows.map(r => String(r.id)), rows: rows.map(toFR) });

/** Classify already-displayed rows. `rawRows` (pre-cleanup, mapped) feeds unlistedAutoRescueIds. */
export function classifyBoard(shown: Row[], board: 'height' | 'ta', rawRows: Row[], rawCount = rawRows.length): BoardResult {
  const same = board === 'height' ? sameHeight : sameTA;
  const duplicates: Finding[] = [];
  const dupNames = new Set<string>();

  for (const name of AUTO_RESCUE_NAMES) {
    const rows = shown.filter(r => r.n === name);
    if (rows.length >= 2) { duplicates.push(finding('auto-rescue-name', name, rows)); dupNames.add(name); }
  }
  for (const group of SAME_PLAYER_GROUPS) {
    const rows = shown.filter(r => group.includes(String(r.id)));
    if (rows.length >= 2) {
      duplicates.push(finding('same-player-group', rows[0].n, rows));
      dupNames.add(rows[0].n);
    }
  }
  for (const r of shown.filter(x => HIDDEN_MEMBER_IDS.has(String(x.id)))) duplicates.push(finding('hidden-id', r.n, [r]));

  const suspects: Finding[] = [];
  const byName = new Map<string, Row[]>();
  for (const r of shown) {
    if (!byName.has(r.n)) byName.set(r.n, []);
    byName.get(r.n)!.push(r);
  }
  for (const [name, rows] of byName) {
    if (rows.length < 2 || dupNames.has(name)) continue;
    const hit = new Set<Row>();
    for (let a = 0; a < rows.length; a++) for (let b = a + 1; b < rows.length; b++) {
      if (String(rows[a].id) !== String(rows[b].id) && same(rows[a], rows[b])) { hit.add(rows[a]); hit.add(rows[b]); }
    }
    if (hit.size >= 2) suspects.push(finding('same-name-same-record', name, [...hit]));
  }

  const listed = new Set(SAME_PLAYER_GROUPS.flat());
  const unlistedAutoRescueIds = AUTO_RESCUE_NAMES.map(name => ({
    name,
    ids: [...new Set(rawRows.filter(r => r.n === name && !listed.has(String(r.id))).map(r => String(r.id)))],
  })).filter(x => x.ids.length > 0);

  return { rawCount, shownCount: shown.length, duplicates, suspects, unlistedAutoRescueIds };
}

export function checkBoard(items: RawItem[], board: 'height' | 'ta'): BoardResult {
  const mapped = board === 'height' ? mapHeight(items) : mapTA(items);
  return classifyBoard(displayRows(mapped, board), board, mapped, items.length);
}

export function boardStatus(b: BoardResult): Status {
  return b.duplicates.length ? 'duplicate' : b.suspects.length ? 'suspect' : 'ok';
}

export function overallStatus(...bs: BoardResult[]): Status {
  const s = bs.map(boardStatus);
  return s.includes('duplicate') ? 'duplicate' : s.includes('suspect') ? 'suspect' : 'ok';
}

export function buildResult(heightItems: RawItem[], taItems: RawItem[], appVersion: string, now = new Date()): CheckResult {
  const height = checkBoard(heightItems, 'height');
  const ta = checkBoard(taItems, 'ta');
  return { checkedAt: now.toISOString(), appVersion, status: overallStatus(height, ta), boards: { height, ta } };
}

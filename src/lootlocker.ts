import { FLR, getPlayerName, getLang } from './utils.js';
import { safeStorage } from './safeStorage.js';
import { secureStorage } from './secureStorage.js';
import { game } from './state.js';
import { getIdentityDiag, getStoredPlayerIdentifierSync, resolvePlayerIdentifier, persistPlayerIdentifier, getStoredTotalCoinsSync, persistTotalCoins, persistPlayerName, bootCoinsReady } from './identity.js';
import { validatePhysicalScore, checkSubmissionRateLimit, computeGameSignature } from './security.js';
import { cleanupLeaderboard, AUTO_RESCUE_NAMES } from './leaderboard-cleanup.js';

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

/**
 * One-time rescue for players whose identity was lost and re-created as a new LootLocker player.
 * Keyed by the NEW LootLocker player_id. Applied when that player's session starts:
 * - coins: the lost total is added once (skipped once local coins already reach it)
 * - pb / ta: the lost personal bests are restored locally and re-submitted under the new account
 *   (skipped when the local record is already as good or better)
 * Old player identifiers are intentionally not stored here (public repo).
 */
interface RescueGrant {
  note: string;
  coins?: number;
  pb?: { alt: number; coins: number; time: number };
  ta?: { time: number; alt: number; coins: number };
  lang?: string;
}

const RESCUE_GRANTS: Record<string, RescueGrant> = {
  '63590557': {
    note: 'JPN YN: lost account 63534284 (2026-10-04)',
    coins: 148062,
    pb: { alt: 144000, coins: 148, time: 154665 },
    ta: { time: 78822, alt: 144000, coins: 83 },
    lang: 'JPN',
  },
  '63616356': {
    note: 'JPN YN: lost account 63590557 (2026-10-11)',
    coins: 172395,
    pb: { alt: 144000, coins: 148, time: 154665 },
    ta: { time: 78122, alt: 144000, coins: 133 },
    lang: 'JPN',
  },
  '63718778': {
    note: 'JPN YN: lost account 63616356 (2026-11-04)',
    coins: 311400,
    pb: { alt: 144000, coins: 162, time: 120112 },
    ta: { time: 71974, alt: 144000, coins: 93 },
    lang: 'JPN',
  },
  '64081725': {
    note: 'JPN YN: lost accounts 63718778 and 64073968 (2026-11-18, 2026-11-19)',
    coins: 381947 + 1578,
    pb: { alt: 144000, coins: 165, time: 117198 },
    ta: { time: 71974, alt: 144000, coins: 93 },
    lang: 'JPN',
  },
  '64184713': {
    note: 'JPN YN: lost account 64081725 (2026-12-05)',
    coins: 419326,
    pb: { alt: 144000, coins: 165, time: 117198 },
    ta: { time: 71974, alt: 144000, coins: 165 },
    lang: 'JPN',
  },
};

// Same keys as RankingAPI.pbKey / RankingAPI.taPbKey (not imported to avoid a module cycle)
const PB_KEY = 'EternalJumper_PB';
const TA_PB_KEY = '8bitJump_TAPB';

async function applyRescueGrant(playerId: any): Promise<void> {
  const grant = RESCUE_GRANTS[String(playerId || '')];
  if (!grant) return;
  await bootCoinsReady;

  if (grant.coins) {
    const local = Math.max(getStoredTotalCoinsSync(), game ? (game.totalCoins || 0) : 0);
    if (local < grant.coins) {
      const restored = local + grant.coins;
      persistTotalCoins(restored);
      if (game) game.totalCoins = restored;
      const el = document.getElementById('shopCoinCounter');
      if (el) el.innerText = restored.toString();
      console.log(`[Rescue] Restored ${grant.coins} coins (${grant.note}). Total: ${restored}`);
    }
  }

  const lang = grant.lang || getLang();

  if (grant.pb) {
    const localPB = secureStorage.getItem<any>(PB_KEY, null);
    const pbEntry = { alt: grant.pb.alt, coins: grant.pb.coins, time: grant.pb.time, t: grant.pb.time };
    const localEntry = localPB ? { alt: localPB.alt || 0, coins: localPB.coins || 0, time: localPB.time || 0, t: localPB.time || 0 } : null;
    if (!localEntry || compareScoreRanking(pbEntry, localEntry) < 0) {
      const restoredPB = { alt: grant.pb.alt, coins: grant.pb.coins, time: grant.pb.time };
      secureStorage.setItem(PB_KEY, restoredPB);
      if (game) game.personalBest = restoredPB;
      await LootLockerAPI.submitScore(grant.pb.alt, grant.pb.coins, grant.pb.time, lang);
      safeStorage.setItem('LL_LAST_FETCH', '0');
      console.log(`[Rescue] Restored personal best ${grant.pb.alt}m (${grant.note})`);
    }
  }

  if (grant.ta) {
    const localTA = secureStorage.getItem<any>(TA_PB_KEY, null);
    const localTime = (localTA && typeof localTA.time === 'number' && localTA.time > 0) ? localTA.time : Infinity;
    if (grant.ta.time < localTime) {
      secureStorage.setItem(TA_PB_KEY, { time: grant.ta.time });
      await LootLockerAPI.submitTimeAttackScore(grant.ta.time, grant.ta.alt, grant.ta.coins, lang);
      safeStorage.setItem('LL_LAST_TA_FETCH', '0');
      console.log(`[Rescue] Restored time attack ${grant.ta.time}ms (${grant.note})`);
    }
  }
}

// ---- Automatic rescue by name (AUTO_RESCUE_NAMES) ----
// A stranger who happens to get the same name also gets the data; accepted by the owner.
const AUTO_RESCUE_KEY = 'EJ_AUTO_RESCUE';
const AUTO_RESCUE_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const autoRescueDone = new Set<string>();

export { AUTO_RESCUE_NAMES };

/** The identity origin record ("creation ms|...") must exist and be at most 7 days old. */
export function isFreshAccountOrigin(origin: string | null | undefined, now: number = Date.now()): boolean {
  const created = Number(String(origin || '').split('|')[0]);
  return Number.isFinite(created) && created > 0 && now - created <= AUTO_RESCUE_MAX_AGE_MS;
}

function parseEntryMeta(e: any): any {
  try { return e && e.metadata ? (JSON.parse(e.metadata) || {}) : {}; } catch (err) { return {}; }
}

/** Entries of `name` that belong to another account. */
export function sameNameOthers(items: any[], name: string, ownId: any): any[] {
  return (items || []).filter(e => {
    if (!e || String(e.member_id) === String(ownId)) return false;
    const m = parseEntryMeta(e);
    return (e.player && e.player.name) === name || m.name === name;
  });
}

export function selectMaxCoins(items: any[], name: string, ownId: any): number {
  let max = 0;
  for (const e of sameNameOthers(items, name, ownId)) {
    const m = parseEntryMeta(e);
    const c = typeof m.coins === 'number' ? m.coins : (typeof e.score === 'number' ? e.score : 0);
    if (c > max) max = c;
  }
  return max;
}

export function selectBestPB(items: any[], name: string, ownId: any): { alt: number; coins: number; time: number } | null {
  let best: any = null;
  for (const e of sameNameOthers(items, name, ownId)) {
    const m = parseEntryMeta(e);
    if (typeof m.alt !== 'number' || m.alt <= 0) continue;
    const time = typeof m.time === 'number' ? m.time : 0;
    const cand = { alt: m.alt, coins: m.coins || 0, time, t: time };
    if (!best || compareScoreRanking(cand, best) < 0) best = cand;
  }
  return best ? { alt: best.alt, coins: best.coins, time: best.time } : null;
}

export function selectBestTA(items: any[], name: string, ownId: any): { time: number; alt: number; coins: number } | null {
  let best: any = null;
  for (const e of sameNameOthers(items, name, ownId)) {
    const m = parseEntryMeta(e);
    if (typeof m.time !== 'number' || m.time <= 0) continue;
    if (!best || m.time < best.time) best = { time: m.time, alt: typeof m.alt === 'number' ? m.alt : 144000, coins: m.coins || 0 };
  }
  return best;
}

async function runAutoRescue(api: any): Promise<void> {
  const name = getPlayerName();
  const pid = String(api.playerId || '');
  if (!pid || !AUTO_RESCUE_NAMES.includes(name)) return;
  if (autoRescueDone.has(pid)) return;
  if (!isFreshAccountOrigin(safeStorage.getItem('EJ_PID_ORIGIN'))) return;
  autoRescueDone.add(pid);
  await bootCoinsReady;

  const [coinItems, pbItems, taItems] = await Promise.all([
    api.fetchBoardEntries(api.coinLeaderboardId),
    api.fetchBoardEntries(api.leaderboardId),
    api.fetchBoardEntries(api.taLeaderboardId),
  ]);
  if (!coinItems && !pbItems && !taItems) { autoRescueDone.delete(pid); return; }
  const lang = getLang();
  let coinsAdded = 0, pbDone = 0, taDone = 0;

  const maxCoins = coinItems ? selectMaxCoins(coinItems, name, pid) : 0;
  const local = Math.max(getStoredTotalCoinsSync(), game ? (game.totalCoins || 0) : 0);
  if (maxCoins > 0 && local < maxCoins) {
    const restored = local + maxCoins;
    persistTotalCoins(restored);
    if (game) game.totalCoins = restored;
    const el = document.getElementById('shopCoinCounter');
    if (el) el.innerText = restored.toString();
    coinsAdded = maxCoins;
    console.log(`[AutoRescue] Restored ${maxCoins} coins for ${name}. Total: ${restored}`);
    await api.syncTotalCoins();
  }

  const pb = pbItems ? selectBestPB(pbItems, name, pid) : null;
  if (pb) {
    const localPB = secureStorage.getItem<any>(PB_KEY, null);
    const pbEntry = { alt: pb.alt, coins: pb.coins, time: pb.time, t: pb.time };
    const localEntry = localPB ? { alt: localPB.alt || 0, coins: localPB.coins || 0, time: localPB.time || 0, t: localPB.time || 0 } : null;
    if (!localEntry || compareScoreRanking(pbEntry, localEntry) < 0) {
      secureStorage.setItem(PB_KEY, pb);
      if (game) game.personalBest = pb;
      await api.submitScore(pb.alt, pb.coins, pb.time, lang);
      safeStorage.setItem('LL_LAST_FETCH', '0');
      pbDone = 1;
      console.log(`[AutoRescue] Restored personal best ${pb.alt}m for ${name}`);
    }
  }

  const ta = taItems ? selectBestTA(taItems, name, pid) : null;
  if (ta) {
    const localTA = secureStorage.getItem<any>(TA_PB_KEY, null);
    const localTime = (localTA && typeof localTA.time === 'number' && localTA.time > 0) ? localTA.time : Infinity;
    if (ta.time < localTime) {
      secureStorage.setItem(TA_PB_KEY, { time: ta.time });
      await api.submitTimeAttackScore(ta.time, ta.alt, ta.coins, lang);
      safeStorage.setItem('LL_LAST_TA_FETCH', '0');
      taDone = 1;
      console.log(`[AutoRescue] Restored time attack ${ta.time}ms for ${name}`);
    }
  }
  safeStorage.setItem(AUTO_RESCUE_KEY, `${Date.now()}|${coinsAdded}|pb${pbDone}|ta${taDone}`);
}

export const LootLockerAPI = {
  hasLootLockerConfig: null,
  isDirectMode: false,
  apiKey: import.meta.env.VITE_LOOTLOCKER_API_KEY || '',
  domainKey: import.meta.env.VITE_LOOTLOCKER_DOMAIN_KEY || '83ib54ok',
  leaderboardId: import.meta.env.VITE_LOOTLOCKER_LEADERBOARD_ID || 'hct2',
  taLeaderboardId: import.meta.env.VITE_LOOTLOCKER_TA_LEADERBOARD_ID || 'tatk',
  coinLeaderboardId: import.meta.env.VITE_LOOTLOCKER_COIN_LEADERBOARD_ID || 'cointtl',
  playerIdentifier: getStoredPlayerIdentifierSync(),
  
  sessionToken: null,
  playerId: safeStorage.getItem('LL_SYS_PLAYER_ID') || null,
  version: `v${import.meta.env.VITE_APP_VERSION}`,
  _initPromise: null as Promise<any> | null,
  _persistedPid: null as string | null,
  logs: [],

  log: function(msg, type = 'info') {
    const timestamp = new Date().toLocaleTimeString();
    this.logs.push({ timestamp, msg, type });
    if (this.logs.length > 200) this.logs.splice(0, this.logs.length - 200);
    if (type === 'error' || type === 'warning') {
      console.warn(`[LootLocker ${type.toUpperCase()}] ${msg}`);
    }
  },


  hasRegisteredPlayer: function(): boolean {
    return !!(
      this.playerId ||
      safeStorage.getItem('LL_SYS_PLAYER_ID') ||
      getStoredPlayerIdentifierSync() ||
      getStoredTotalCoinsSync() > 0
    );
  },

  checkConfig: async function() {
    if (this.hasLootLockerConfig !== null) return this.hasLootLockerConfig;
    
    this.log('Checking LootLocker configuration...', 'info');
    
    // 1. Try Express Proxy backend check first (dev only: production is static GitHub Pages)
    if (import.meta.env.DEV) try {
      this.log('Checking Express Server proxy availability...', 'info');
      let r = await fetch('/api/lootlocker/config-check');
      if (r.ok) {
        let contentType = r.headers.get("content-type");
        if (contentType && contentType.includes("application/json")) {
          let d = await r.json();
          if (d.hasLootLocker) {
            this.hasLootLockerConfig = true;
            this.isDirectMode = false;
            this.log('Server proxy active (hasLootLocker = true)', 'success');
            return d;
          } else {
            this.log('Server proxy reported that LOOTLOCKER_API_KEY is not set on server side.', 'warning');
          }
        }
      } else {
        this.log(`Server configuration check returned status: ${r.status}`, 'warning');
      }
    } catch (e) {
      this.log(`Server check failed/unavailable: ${e.message} (Possibly static hosting)`, 'info');
    }

    // 2. Fallback to direct client-side requests if Express is missing but VITE env vars are available
    const clientKey = this.apiKey;
    const clientDomain = this.domainKey;
    if (clientKey && clientKey !== 'YOUR_API_KEY_HERE' && clientKey.trim() !== '' && clientDomain) {
      this.hasLootLockerConfig = true;
      this.isDirectMode = true;
      this.log(`Static hosting mode active. Direct connection via Domain: ${clientDomain}`, 'success');
      return true;
    }

    this.log('No LootLocker credentials found on server or compiled client-side. Leaderboards disabled.', 'error');
    this.hasLootLockerConfig = false;
    return false;
  },

  /**
   * fetch() for authenticated LootLocker calls. Always sends the CURRENT session token (direct
   * mode) and, when LootLocker rejects it as expired/invalid (401/403), logs in again once and
   * retries. Without this a long-lived tab kept failing every submit until reload.
   */
  sessionFetch: async function(url: string, init: any = {}): Promise<Response> {
    const send = () => {
      const headers = { ...(init.headers || {}) };
      if (this.isDirectMode && this.sessionToken) headers['x-session-token'] = this.sessionToken;
      return fetch(url, { ...init, headers });
    };
    let r = await send();
    if (this.isDirectMode && (r.status === 401 || r.status === 403)) {
      this.log(`Session rejected (${r.status}); logging in again`, 'warning');
      this.sessionToken = null;
      if (await this.init()) r = await send();
    }
    return r;
  },

  // Last coin total confirmed on the cloud leaderboard this session (null = not yet confirmed)
  knownRemoteCoins: null as number | null,

  /**
   * Fetches this player's coin total from the cloud leaderboard.
   * Returns 0 when the player has no entry yet, or null when it could not be confirmed.
   */
  fetchRemoteCoins: async function(): Promise<number | null> {
    if (!this.coinLeaderboardId || !await this.init()) return null;
    try {
      let r;
      if (this.isDirectMode) {
        let url = `https://${this.domainKey}.api.lootlocker.io/game/leaderboards/${this.coinLeaderboardId}/member/${this.playerId}`;
        r = await this.sessionFetch(url, {
          headers: {
            'Content-Type': 'application/json',
            'x-session-token': this.sessionToken
          }
        });
      } else {
        r = await fetch(`/api/lootlocker/leaderboards/member?member_id=${this.playerId}&session_token=${encodeURIComponent(this.sessionToken)}&leaderboard_id=${this.coinLeaderboardId}`);
      }
      if (r.status === 404) {
        this.knownRemoteCoins = 0;
        return 0;
      }
      if (!r.ok) return null;
      let d = await r.json();
      let remote = (d && typeof d.score === 'number' && d.score > 0) ? d.score : 0;
      this.knownRemoteCoins = remote;
      return remote;
    } catch(e: any) {
      console.warn("Failed to fetch remote coins", e);
      return null;
    }
  },

  /** Restores coins / PB / TA of older accounts with the same name (AUTO_RESCUE_NAMES) on a new account. */
  autoRescue: async function(): Promise<void> {
    try {
      await runAutoRescue(this);
    } catch (e: any) {
      console.warn('[AutoRescue] failed', e);
    }
  },

  /** All entries of a leaderboard (paginated), or null when it could not be read. */
  fetchBoardEntries: async function(boardId: string): Promise<any[] | null> {
    if (!boardId || !await this.init()) return null;
    try {
      const headers: any = { 'Content-Type': 'application/json' };
      if (this.isDirectMode && this.sessionToken) headers['x-session-token'] = this.sessionToken;
      const fetchPage = async (cursor?: any) => {
        const afterQuery = cursor ? `&after=${encodeURIComponent(cursor)}` : '';
        if (this.isDirectMode) {
          return await this.sessionFetch(`https://${this.domainKey}.api.lootlocker.io/game/leaderboards/${boardId}/list?count=2000${afterQuery}`, { headers });
        }
        return await fetch(`/api/lootlocker/leaderboards/list?count=2000${afterQuery}&session_token=${encodeURIComponent(this.sessionToken || '')}&leaderboard_id=${boardId}`, { headers });
      };
      let r = await fetchPage();
      if (!r.ok) return null;
      let d = await r.json();
      const all: any[] = [];
      if (d.items) all.push(...d.items);
      while (d.pagination && d.pagination.next_cursor && d.items && d.items.length > 0 && all.length < (d.pagination.total || 10000)) {
        r = await fetchPage(d.pagination.next_cursor);
        if (!r.ok) break;
        d = await r.json();
        if (d.items && d.items.length > 0) all.push(...d.items); else break;
      }
      return all;
    } catch (e: any) {
      console.warn('[AutoRescue] board fetch failed', e);
      return null;
    }
  },

  // Raises local coins (all storage layers + game state + shop counter) to the given total
  pullUpLocalCoins: function(total: number) {
    persistTotalCoins(total);
    if (game && (game.totalCoins || 0) < total) {
      game.totalCoins = total;
    }
    let el = document.getElementById('shopCoinCounter');
    if (el && game) el.innerText = game.totalCoins.toString();
  },

  syncTotalCoins: async function() {
    // Only attempt to fetch remote coins if player has already registered or has stored identity
    if (!this.hasRegisteredPlayer()) return;

    let remoteTotal = await this.fetchRemoteCoins();
    // Never submit without knowing the cloud value
    if (remoteTotal === null) return;

    let localTotal = getStoredTotalCoinsSync();
    if (remoteTotal > localTotal) {
      this.log(`Remote coins (${remoteTotal}) > Local coins (${localTotal}). Syncing to local.`, 'info');
      this.pullUpLocalCoins(remoteTotal);
    } else if (localTotal > remoteTotal && localTotal > 0) {
      await this.submitCoinScore(localTotal, getLang());
    }
  },

  submitPendingScores: async function() {
    try {
      let pending = JSON.parse(safeStorage.getItem('LL_PENDING_SCORES') || '[]');
      if (pending && pending.length > 0) {
        this.log(`Found ${pending.length} pending scores, attempting to submit...`, 'info');
        let remaining = [];
        for (let s of pending) {
           let timeVal = (typeof s.time === 'number' && s.time > 0) ? s.time : (s.t || 0);
           let success = await this.submitScore(s.alt, s.coins, timeVal, s.lang, true);
           if (!success) remaining.push(s);
        }
        safeStorage.setItem('LL_PENDING_SCORES', JSON.stringify(remaining));
      }
    } catch(e) {
      safeStorage.removeItem('LL_PENDING_SCORES');
    }

    try {
      let pendingTA = JSON.parse(safeStorage.getItem('LL_PENDING_TA_SCORES') || '[]');
      if (pendingTA && pendingTA.length > 0) {
        this.log(`Found ${pendingTA.length} pending TA scores, attempting to submit...`, 'info');
        let remainingTA = [];
        for (let s of pendingTA) {
           let timeVal = (typeof s.time === 'number' && s.time > 0) ? s.time : (s.t || 0);
           let success = await this.submitTimeAttackScore(timeVal, s.alt, s.coins, s.lang, true);
           if (!success) remainingTA.push(s);
        }
        safeStorage.setItem('LL_PENDING_TA_SCORES', JSON.stringify(remainingTA));
      }
    } catch(e) {
      safeStorage.removeItem('LL_PENDING_TA_SCORES');
    }
  },
  init: async function() {
    const isConfigured = await this.checkConfig();
    if (!isConfigured) {
      this.log('Initialization aborted (Not Configured)', 'error');
      return false;
    }

    
    if (!this.playerIdentifier) {
      this.playerIdentifier = await resolvePlayerIdentifier();
      this.log(`Resolved Player Identifier: ${this.playerIdentifier}`, 'info');
    } else if (this._persistedPid !== this.playerIdentifier) {
      persistPlayerIdentifier(this.playerIdentifier);
      this._persistedPid = this.playerIdentifier;
      this.log(`Loaded existing Player Identifier: ${this.playerIdentifier}`, 'info');
    }
    
    if (this.sessionToken) {
      this.log('Active session token already loaded.', 'success');
      return true;
    }

    if (this._initPromise) {
      return this._initPromise;
    }

    // The player can be switched while this login is in flight (passkey restore). The result is only
    // applied if it still belongs to the current player; otherwise a late reply for the previous
    // identity would overwrite the new session and later submissions would go to the wrong account.
    const sessionPid = this.playerIdentifier;
    const loginPromise = (async () => {
      try {
        let r;
        let url = '';
        if (this.isDirectMode) {
          url = `https://${this.domainKey}.api.lootlocker.io/game/v2/session/guest`;
          this.log(`POSTing to Direct API: ${url}`, 'info');
          r = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              game_key: this.apiKey,
              player_identifier: sessionPid,
              game_version: this.version.replace('v', '')
            })
          });
        } else {
          url = '/api/lootlocker/session/guest';
          this.log(`POSTing to Server Proxy: ${url}`, 'info');
          r = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              player_identifier: sessionPid,
              game_version: this.version.replace('v', '')
            })
          });
        }

        this.log(`Session response status: ${r.status}`, 'info');
        let d = await r.json();
        
        if (!r.ok) {
          this.log(`Session initialization error: ${JSON.stringify(d)}`, 'error');
          return false;
        }
        
        if (this.playerIdentifier !== sessionPid) {
          this.log('Player changed during login; discarding the stale session', 'warning');
          return false;
        }

        if (d.session_token) {
          this.sessionToken = d.session_token;
          setTimeout(() => this.submitPendingScores(), 2000);
          this.playerId = d.player_id;
          safeStorage.setItem('LL_SYS_PLAYER_ID', this.playerId);
          this.log(`Session connected successfully! Player ID: ${this.playerId}`, 'success');
          applyRescueGrant(this.playerId).catch(() => {});
          this.autoRescue();
          
          // Use client-generated or loaded customizable player name (e.g., "JPN XY").
          // Right after a passkey restore, the server holds the player's real name: adopt it
          // instead of overwriting it with the random name this device generated.
          try {
            if (safeStorage.getItem('EJ_ADOPT_SERVER_NAME') === '1') {
              safeStorage.removeItem('EJ_ADOPT_SERVER_NAME');
              const serverName = typeof d.player_name === 'string' ? d.player_name.trim() : '';
              if (/^(?:[A-Z]{3}|---)\s[A-Z0-9.\-_!?]{2}$/.test(serverName)) {
                persistPlayerName(serverName);
              }
            }
            let localName = getPlayerName();
            let tn = document.getElementById('gamePlayerName');
            if (tn) tn.innerText = 'ID: ' + localName;
            this.setPlayerName(localName);
          } catch(e) {}

          return d;
        }
        this.log('No session token in response data.', 'error');
        return false;
      } catch (e) {
        this.log(`Session guest login failed: ${e.message}`, 'error');
        return false;
      } finally {
        if (this._initPromise === loginPromise) this._initPromise = null;
      }
    })();
    this._initPromise = loginPromise;

    return loginPromise;
  },



  getTimeAttackScores: async function(lm = 2000) {
    if (!this.taLeaderboardId) return null;
    this.log(`Attempting to fetch all TA scores...`, 'info');
    if (this.isDirectMode && !await this.init()) return null;
    try {
      let allItems: any[] = [];
      let headers: any = { 'Content-Type': 'application/json' };
      if (this.isDirectMode && this.sessionToken) {
        headers['x-session-token'] = this.sessionToken;
      }

      let fetchPage = async (cursor?: any) => {
        let afterQuery = cursor ? `&after=${encodeURIComponent(cursor)}` : '';
        if (this.isDirectMode) {
          let url = `https://${this.domainKey}.api.lootlocker.io/game/leaderboards/${this.taLeaderboardId}/list?count=${lm}${afterQuery}`;
          return await this.sessionFetch(url, { headers });
        } else {
          return await fetch(`/api/lootlocker/leaderboards/list?count=${lm}${afterQuery}&session_token=${encodeURIComponent(this.sessionToken || '')}&leaderboard_id=${this.taLeaderboardId}`, { headers });
        }
      };

      let r = await fetchPage();
      let d = await r.json();
      if (!r.ok) return null;
      if (d.items) allItems.push(...d.items);

      while (d.pagination && d.pagination.next_cursor && d.items && d.items.length > 0 && allItems.length < (d.pagination.total || 10000)) {
        let nextR = await fetchPage(d.pagination.next_cursor);
        if (!nextR.ok) break;
        d = await nextR.json();
        if (d.items && d.items.length > 0) {
          allItems.push(...d.items);
        } else {
          break;
        }
      }
      
      let validItems = [];
      allItems.forEach(i => {
        let m = null;
        try { if (i.metadata) m = JSON.parse(i.metadata); } catch(e) {}
        
        let rawScore = i.score;
        let actualMs = (typeof rawScore === 'number') ? (rawScore > 500000000 ? (1000000000 - rawScore) : rawScore) : 0;
        let alt = (m && typeof m.alt === 'number') ? m.alt : 144000;
        let coins = (m && typeof m.coins === 'number') ? m.coins : 0;
        let lang = (m && m.lang) ? m.lang : '---';
        let playerName = (i.player && i.player.name) ? i.player.name : '???';

        // Check if time is in valid reasonable range
        if (actualMs > 0 && actualMs < 86400000) {
            const physValidation = validatePhysicalScore(alt, coins, actualMs);
            if (physValidation.valid) {
                let isManualTarget = ["SWE SD","USA JW","LTU RJ","JPN SH","LTU EE","SPA Y9","USA 27","JPN 05"].includes(playerName);
                let ts = (m && typeof m.ts === 'number') ? m.ts : 0;
                validItems.push({ 
                  id: i.member_id, 
                  _originalRank: i.rank, 
                  alt: alt, 
                  coins: coins, 
                  lang: lang, 
                  n: playerName, 
                  t: actualMs, 
                  time: actualMs,
                  ts: ts,
                  d: (m && !!m.d) || isManualTarget 
                });
            }
        }
      });
      // Deduplicate by name but ONLY if explicitly flagged as a duplication bug
      let deduplicateItems = (items: any[]) => {
          let merged = [];
          for (let item of items) {
              let isDuplicate = false;
              for (let existing of merged) {
                  if (item.n === existing.n) {
                      // Only merge if one of them is explicitly flagged as a duplicate account
                      if (item.d || existing.d) {
                          isDuplicate = true;
                          // Keep the better score (lower time, tie-break with oldest date)
                          let isBetter = compareTARanking(item, existing) < 0;
                          if (isBetter) {
                              Object.assign(existing, item); // Overwrite existing with better item
                          }
                          // Persist the dup flag
                          existing.d = true;
                          break;
                      }
                  }
              }
              if (!isDuplicate) {
                  merged.push(item);
              }
          }
          return merged;
      };
      
      validItems = cleanupLeaderboard(validItems, compareTARanking,
        (a, b) => Math.floor(a.time / 10) === Math.floor(b.time / 10));
      validItems = deduplicateItems(validItems);
      // Sort by lowest time, tie-break with oldest date
      validItems.sort(compareTARanking);
      validItems.forEach((v, idx) => v.rank = idx + 1);
      return validItems;
    } catch(e) {
      this.log(`TA Score fetch failed: ${e.message}`, 'error');
      return null;
    }
  },

  getMemberScore: async function() {
    if (!this.hasRegisteredPlayer()) return { notFound: true };
    if (!await this.init()) return null;
    try {
      let r;
      if (this.isDirectMode) {
        let url = `https://${this.domainKey}.api.lootlocker.io/game/leaderboards/${this.leaderboardId}/member/${this.playerId}`;
        r = await this.sessionFetch(url, {
          headers: {
            'Content-Type': 'application/json',
            'x-session-token': this.sessionToken
          }
        });
      } else {
        r = await fetch(`/api/lootlocker/leaderboards/member?member_id=${this.playerId}&session_token=${encodeURIComponent(this.sessionToken)}`);
      }
      if (r.ok) {
        let d = await r.json();
        if (d && typeof d.score === 'number' && d.score > 0 && d.rank !== 0) {
          let score = d.score;
          let alt = Math.floor(score / 1000);
          let coins = score % 1000;
          let time = 0;
          let lang = null;
          let rank = d.rank || null;
          try {
            if (d.metadata) {
              let m = JSON.parse(d.metadata);
              // Prefer millisecond precision; m.t is whole seconds
              time = (typeof m.time === 'number' && m.time > 0) ? m.time : (m.t ? m.t * 1000 : 0);
              if (m.lang) lang = m.lang;
            }
          } catch(e) {}
          return { alt, coins, time, lang, rank };
        } else {
          return { notFound: true };
        }
      } else if (r.status === 404 || r.status === 400) {
        return { notFound: true };
      }
    } catch(e) {
      this.log(`Failed to fetch member score: ${e.message}`, 'error');
    }
    return null;
  },

  getMemberTAScore: async function() {
    if (!this.taLeaderboardId) return null;
    if (!this.hasRegisteredPlayer()) return { notFound: true };
    if (!await this.init()) return null;
    try {
      let r;
      if (this.isDirectMode) {
        let url = `https://${this.domainKey}.api.lootlocker.io/game/leaderboards/${this.taLeaderboardId}/member/${this.playerId}`;
        r = await this.sessionFetch(url, {
          headers: {
            'Content-Type': 'application/json',
            'x-session-token': this.sessionToken
          }
        });
      } else {
        r = await fetch(`/api/lootlocker/leaderboards/member?member_id=${this.playerId}&session_token=${encodeURIComponent(this.sessionToken)}&leaderboard_id=${this.taLeaderboardId}`);
      }
      if (r.ok) {
        let d = await r.json();
        if (d && typeof d.score === 'number' && d.score > 0 && d.rank !== 0) {
          let time = 1000000000 - d.score;
          let alt = 144000;
          let coins = 0;
          let lang = null;
          try {
            if (d.metadata) {
              let m = JSON.parse(d.metadata);
              if (typeof m.alt === 'number') alt = m.alt;
              if (typeof m.coins === 'number') coins = m.coins;
              if (m.lang) lang = m.lang;
            }
          } catch(e) {}
          if (time > 0 && time < 86400000) {
            return { time, alt, coins, lang, rank: d.rank || null };
          } else {
            return { notFound: true };
          }
        } else {
          return { notFound: true };
        }
      } else if (r.status === 404 || r.status === 400) {
        return { notFound: true };
      }
    } catch(e) {
      this.log(`Failed to fetch member TA score: ${e.message}`, 'error');
    }
    return null;
  },

  setPlayerName: async function(name: string) {
    if (!await this.init()) return;
    try {
      if (this.isDirectMode) {
        let url = `https://${this.domainKey}.api.lootlocker.io/game/player/name`;
        await this.sessionFetch(url, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'x-session-token': this.sessionToken
          },
          body: JSON.stringify({ name: name })
        });
      } else {
        await fetch('/api/lootlocker/player/name', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ name: name, session_token: this.sessionToken })
        });
      }
    } catch(e: any) {
      this.log(`Failed to set player name: ${e.message}`, 'error');
    }
  },
  submitScore: async function(a, c, t, l, isRetry = false) {
    c = Math.min(c || 0, 999);
    
    // Anti-Cheat: Validate physical feasibility
    const validation = validatePhysicalScore(a, c, t);
    if (!validation.valid) {
      this.log(`Score submission rejected by anti-cheat: ${validation.reason} (alt=${a}, coins=${c}, time=${t})`, 'warning');
      return false;
    }

    // Helper to queue score locally for retry
    const queuePendingScore = () => {
      if (!isRetry) {
        try {
          let pending = JSON.parse(safeStorage.getItem('LL_PENDING_SCORES') || '[]');
          pending.push({ alt: a, coins: c, lang: l, t: t, timestamp: Date.now() });
          pending.sort(compareScoreRanking);
          pending = pending.slice(0, 1);
          safeStorage.setItem('LL_PENDING_SCORES', JSON.stringify(pending));
          this.log('Score saved locally for offline queue (PB only).', 'warning');
        } catch (err) {
          safeStorage.removeItem('LL_PENDING_SCORES');
        }
      }
    };

    // Anti-Cheat: Rate limit rapid automated submissions
    if (!isRetry && !checkSubmissionRateLimit()) {
      this.log('Score submission throttled: minimum interval violation, queuing for next retry', 'warning');
      queuePendingScore();
      return false;
    }

    this.log(`Attempting to submit score: ${a}m (Coins: ${c}, Lang: ${l})`, 'info');
    if (!await this.init()) {
      this.log('Score submission aborted (Init Failed), queuing for next retry', 'error');
      queuePendingScore();
      return false;
    }
    let sc = a * 1000 + c;
    let sig = computeGameSignature(a, c, t, l);
    let isDup = safeStorage.getItem('LL_IS_DUPLICATE_BUG') === 'true' ? 1 : 0;
    let meta = JSON.stringify({
      alt: a,
      coins: c,
      lang: l,
      t: Math.floor(t / 1000),
      time: t,
      ts: Date.now(),
      act: (a >= 144000) ? 'クリア達成' : '高度記録更新',
      sig: sig,
      d: isDup
    });
    try {
      let r;
      if (this.isDirectMode) {
        let url = `https://${this.domainKey}.api.lootlocker.io/game/leaderboards/${this.leaderboardId}/submit`;
        this.log(`Submitting score directly to: ${url}`, 'info');
        r = await this.sessionFetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-session-token': this.sessionToken
          },
          body: JSON.stringify({ member_id: this.playerId ? this.playerId.toString() : undefined, score: sc, metadata: meta })
        });
      } else {
        this.log('Submitting score via server proxy...', 'info');
        r = await fetch('/api/lootlocker/leaderboards/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            member_id: this.playerId ? this.playerId.toString() : undefined,
            score: sc,
            metadata: meta,
            session_token: this.sessionToken
          })
        });
      }

      this.log(`Score submit response status: ${r.status}`, 'info');
      let d = await r.json();
      if (!r.ok) {
        this.log(`Score submission error: ${JSON.stringify(d)}`, 'error');
        if (isRetry && r.status >= 400 && r.status < 500 && r.status !== 429) {
           this.log('Permanent error during retry. Dropping score from pending queue.', 'error');
           return true; 
        }
        return false;
      }
      this.log('Score successfully registered on LootLocker!', 'success');
      return d;
    } catch (e) {
      this.log(`Score submission failed (offline?): ${e.message}`, 'error');
      if (!isRetry) {
        try {
          let pending = JSON.parse(safeStorage.getItem('LL_PENDING_SCORES') || '[]');
          pending.push({ alt: a, coins: c, lang: l, t: t, timestamp: Date.now() });
          pending.sort(compareScoreRanking);
          pending = pending.slice(0, 1);
          safeStorage.setItem('LL_PENDING_SCORES', JSON.stringify(pending));
          this.log('Score saved locally for offline queue (PB only).', 'warning');
        } catch (err) {
          safeStorage.removeItem('LL_PENDING_SCORES');
        }
      }
      return false;
    }
  },

  cachedLeaderboardEtag: null,
  cachedLeaderboardData: null,

  submitCoinScore: async function(coins, lang) {
    if (!this.coinLeaderboardId) {
      this.log('Coin submission skipped (no coin leaderboard ID)', 'info');
      return false;
    }

    const currentBest = getStoredTotalCoinsSync();
    let sc = Math.floor(Math.max(coins || 0, currentBest || 0));

    // Never submit 0 coins to prevent accidentally erasing remote record
    if (sc <= 0) {
      this.log('Coin submission skipped (coin total is 0)', 'info');
      return false;
    }

    // Always persist highest known coin total across all storage layers
    persistTotalCoins(sc);

    this.log(`Attempting to submit Coin score: ${sc} (Lang: ${lang})`, 'info');
    if (!await this.init()) {
      this.log('Coin Score submission aborted (Init Failed)', 'error');
      return false;
    }

    // Pre-submit cloud guard: confirm the cloud total first and never send a lower value
    let remote = this.knownRemoteCoins;
    if (remote === null) remote = await this.fetchRemoteCoins();
    if (remote === null) {
      this.log('Coin Score submission skipped (cloud total could not be confirmed)', 'warning');
      return false;
    }
    if (remote > sc) {
      this.log(`Cloud coins (${remote}) > local (${sc}). Restoring local instead of submitting.`, 'info');
      this.pullUpLocalCoins(remote);
      return false;
    }

    let sig = computeGameSignature(0, sc, 0, lang);
    let isDup = safeStorage.getItem('LL_IS_DUPLICATE_BUG') === 'true' ? 1 : 0;
    let meta = JSON.stringify({
      coins: sc,
      lang: lang,
      name: getPlayerName(),
      ts: Date.now(),
      act: 'コイン更新',
      sig: sig,
      d: isDup,
      diag: getIdentityDiag()
    });

    try {
      let r;
      if (this.isDirectMode) {
        let url = `https://${this.domainKey}.api.lootlocker.io/game/leaderboards/${this.coinLeaderboardId}/submit`;
        r = await this.sessionFetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-session-token': this.sessionToken
          },
          body: JSON.stringify({ member_id: this.playerId ? this.playerId.toString() : undefined, score: sc, metadata: meta })
        });
      } else {
        r = await fetch('/api/lootlocker/leaderboards/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            member_id: this.playerId ? this.playerId.toString() : undefined,
            score: sc,
            metadata: meta,
            session_token: this.sessionToken,
            leaderboard_id: this.coinLeaderboardId
          })
        });
      }
      if (!r.ok) {
        this.log('Coin Score submission error', 'error');
        return false;
      }
      this.log('Coin Score successfully submitted.', 'success');
      this.knownRemoteCoins = sc;
      return await r.json();
    } catch (e) {
      this.log(`Coin Score submission failed: ${e.message}`, 'error');
      return false;
    }
  },

  submitTimeAttackScore: async function(t, a, c, l, isRetry = false) {
    if (!this.taLeaderboardId) {
      this.log('Time Attack submission skipped (no TA leaderboard ID)', 'info');
      return false;
    }
    c = Math.min(c || 0, 999);

    // Anti-Cheat: Validate physical feasibility
    const validation = validatePhysicalScore(a || 144000, c, t);
    if (!validation.valid) {
      this.log(`TA Score submission rejected by anti-cheat: ${validation.reason} (alt=${a}, coins=${c}, time=${t})`, 'warning');
      return false;
    }

    // Helper to queue TA score locally for retry
    const queuePendingTAScore = () => {
      if (!isRetry) {
        try {
          let pending = JSON.parse(safeStorage.getItem('LL_PENDING_TA_SCORES') || '[]');
          pending.push({ alt: a || 144000, coins: c, lang: l, t: t, time: t, timestamp: Date.now() });
          pending.sort(compareTARanking);
          pending = pending.slice(0, 1);
          safeStorage.setItem('LL_PENDING_TA_SCORES', JSON.stringify(pending));
          this.log('TA score saved locally for offline queue.', 'warning');
        } catch (err) {
          safeStorage.removeItem('LL_PENDING_TA_SCORES');
        }
      }
    };

    // Anti-Cheat: Rate limit rapid automated submissions
    if (!isRetry && !checkSubmissionRateLimit('time_attack')) {
      this.log('TA Score submission throttled: minimum interval violation, queuing for retry', 'warning');
      queuePendingTAScore();
      return false;
    }

    this.log(`Attempting to submit TA score: time ${t}ms (Lang: ${l})`, 'info');
    if (!await this.init()) {
      this.log('TA Score submission aborted (Init Failed), queuing for retry', 'error');
      queuePendingTAScore();
      return false;
    }
    // Convert time to a score where higher is better, e.g. 100,000,000 - Math.floor(t)
    let sc = 1000000000 - Math.floor(t);
    let sig = computeGameSignature(a, c, t, l);
    let isDup = safeStorage.getItem('LL_IS_DUPLICATE_BUG') === 'true' ? 1 : 0;
    let meta = JSON.stringify({
      alt: a,
      coins: c,
      lang: l,
      t: Math.floor(t / 1000),
      time: t,
      ts: Date.now(),
      act: 'クリア達成 (TA)',
      sig: sig,
      d: isDup
    });
    try {
      let r;
      if (this.isDirectMode) {
        let url = `https://${this.domainKey}.api.lootlocker.io/game/leaderboards/${this.taLeaderboardId}/submit`;
        r = await this.sessionFetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-session-token': this.sessionToken
          },
          body: JSON.stringify({ member_id: this.playerId ? this.playerId.toString() : undefined, score: sc, metadata: meta })
        });
      } else {
        r = await fetch('/api/lootlocker/leaderboards/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            member_id: this.playerId ? this.playerId.toString() : undefined,
            score: sc,
            metadata: meta,
            session_token: this.sessionToken,
            leaderboard_id: this.taLeaderboardId
          })
        });
      }
      if (!r.ok) {
        this.log('TA Score submission error', 'error');
        if (isRetry && r.status >= 400 && r.status < 500 && r.status !== 429) {
          this.log('Permanent error during TA retry. Dropping score from queue.', 'error');
          return true;
        }
        queuePendingTAScore();
        return false;
      }
      this.log('TA Score successfully submitted.', 'success');
      return await r.json();
    } catch (e) {
      this.log(`TA Score submission failed (offline?): ${e.message}`, 'error');
      queuePendingTAScore();
      return false;
    }
  },

  getScores: async function(lm = 2000) {
    this.log(`Attempting to fetch all scores (count: ${lm})...`, 'info');
    if (this.isDirectMode && !await this.init()) {
      this.log('Score fetch aborted (Init Failed)', 'error');
      return null;
    }
    try {
      let allItems: any[] = [];
      let headers: any = {
        'Content-Type': 'application/json'
      };
      if (this.cachedLeaderboardEtag) {
        headers['If-None-Match'] = this.cachedLeaderboardEtag;
      }

      let fetchPage = async (cursor?: any) => {
        let afterQuery = cursor ? `&after=${encodeURIComponent(cursor)}` : '';
        if (this.isDirectMode) {
          let url = `https://${this.domainKey}.api.lootlocker.io/game/leaderboards/${this.leaderboardId}/list?count=${lm}${afterQuery}`;
          if (this.sessionToken) headers['x-session-token'] = this.sessionToken;
          return await this.sessionFetch(url, { headers });
        } else {
          return await fetch(`/api/lootlocker/leaderboards/list?count=${lm}${afterQuery}&session_token=${encodeURIComponent(this.sessionToken || '')}`, { headers });
        }
      };

      let r = await fetchPage();
      if (r.status === 304 && this.cachedLeaderboardData) {
        this.log('304 Not Modified: Using cached scores', 'success');
        return this.cachedLeaderboardData;
      }
      
      let d = await r.json();
      if (!r.ok) {
        this.log(`Score fetch error: ${JSON.stringify(d)}`, 'error');
        return null;
      }
      
      if (r.headers.get('ETag')) {
        this.cachedLeaderboardEtag = r.headers.get('ETag');
      }
      
      if (!d.items) {
        this.log('No items returned in score list.', 'warning');
        return null;
      }
      
      allItems.push(...d.items);

      while (d.pagination && d.pagination.next_cursor && d.items && d.items.length > 0 && allItems.length < (d.pagination.total || 10000)) {
        let nextR = await fetchPage(d.pagination.next_cursor);
        if (!nextR.ok) break;
        d = await nextR.json();
        if (d.items && d.items.length > 0) {
          allItems.push(...d.items);
        } else {
          break;
        }
      }

      this.log(`Successfully fetched ${allItems.length} records!`, 'success');
      
      let validItems = [];
      allItems.forEach(i => {
        let m: any = { alt: FLR(i.score / 1000), coins: i.score % 1000, lang: '---', t: 0, sig: '', d: 0 };
        try {
          if (i.metadata) m = JSON.parse(i.metadata);
        } catch (e) {}
        
        let alt = (typeof m.alt === 'number' && m.alt > 0) ? m.alt : FLR(i.score / 1000);
        let coins = (typeof m.coins === 'number' && m.coins >= 0) ? m.coins : (i.score % 1000);
        let playTimeMs = (typeof m.time === 'number' && m.time > 0) ? m.time : ((typeof m.t === 'number') ? (m.t > 86400 ? m.t : m.t * 1000) : 0);
        let lang = m.lang || '---';

        // Physical feasibility check (bounds, realistic speed, altitude max, coins max)
        const physValidation = validatePhysicalScore(alt, coins, playTimeMs);
        let isValid = physValidation.valid;
        
        // Exclude 0m scores
        if (!alt || alt <= 0) {
            isValid = false;
        }
        
        if (isValid) {
            let playerName = (i.player && i.player.name) ? i.player.name : '???';
            // MANUALLY FLAG SPECIFIC USERS WHO SUFFERED THE DUPLICATION BUG BEFORE THE FIX WAS DEPLOYED
            // Add their exact in-game names here.
            let isManualTarget = ["SWE SD","USA JW","LTU RJ","JPN SH","LTU EE","SPA Y9","USA 27","JPN 05"].includes(playerName);
            let ts = (m && typeof m.ts === 'number') ? m.ts : 0;
            validItems.push({ id: i.member_id, _originalRank: i.rank, alt: alt, coins: coins, lang: lang, n: playerName, t: playTimeMs, time: playTimeMs, ts: ts, d: !!m.d || isManualTarget });
        }
      });
      
      // Deduplicate by name but ONLY if explicitly flagged as a duplication bug
      let deduplicateItemsAlt = (items: any[]) => {
          let merged = [];
          for (let item of items) {
              let isDuplicate = false;
              for (let existing of merged) {
                  if (item.n === existing.n) {
                      // Only merge if one of them is explicitly flagged as a duplicate account
                      if (item.d || existing.d) {
                          isDuplicate = true;
                          // Keep the better score (altitude -> coins -> oldest date)
                          let isBetter = compareScoreRanking(item, existing) < 0;
                          if (isBetter) {
                              Object.assign(existing, item); // Overwrite existing with better item
                          }
                          // Persist the dup flag
                          existing.d = true;
                          break;
                      }
                  }
              }
              if (!isDuplicate) {
                  merged.push(item);
              }
          }
          return merged;
      };
      
      validItems = cleanupLeaderboard(validItems, compareScoreRanking,
        (a, b) => a.alt === b.alt && a.coins === b.coins);
      validItems = deduplicateItemsAlt(validItems);
      // Sort by altitude (highest), coins (highest), tie-break with oldest date
      validItems.sort(compareScoreRanking);

      // Re-assign ranks based on filtered list
      validItems.forEach((v, idx) => {
         v.rank = idx + 1;
      });
      
      this.cachedLeaderboardData = validItems;
      return validItems;

    } catch (e) {
      this.log(`Score fetch failed (offline?): ${e.message}`, 'error');
      return null;
    }
  },

  resetPlayerSession: function() {
    this.log('Resetting player identifier and session...', 'warning');
    safeStorage.removeItem('LL_PID');
    safeStorage.removeItem('LL_SYS_PLAYER_ID');
    this.playerIdentifier = null;
    this.sessionToken = null;
    this.playerId = null;
    this.knownRemoteCoins = null;
  }
};

// Auto sync/resolve pid if missing or ensure multi-layer persistence
if (!LootLockerAPI.playerIdentifier) {
  // Try synchronous multi-layer lookup (localStorage or Cookie)
  const syncPid = getStoredPlayerIdentifierSync();
  if (syncPid) {
    LootLockerAPI.playerIdentifier = syncPid;
  } else {
    // Schedule async IDB resolution before any first network call
    resolvePlayerIdentifier().then(pid => {
      LootLockerAPI.playerIdentifier = pid;
    });
  }
} else {
  persistPlayerIdentifier(LootLockerAPI.playerIdentifier);
}


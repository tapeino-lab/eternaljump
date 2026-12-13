import { safeStorage, safeCrypto } from './safeStorage.js';
import { secureStorage } from './secureStorage.js';

/**
 * Multi-layer Identity Storage & Persistence Manager
 * Ensures player identity (LL_PID) and custom name persist across:
 * 1. PWA standalone vs normal browser tab
 * 2. URL variations / bookmarks (different paths/query strings/origins)
 * 3. iOS Safari 7-day ITP localStorage cleanups
 * 
 * Layers utilized:
 * - Layer 1: localStorage (fastest synchronous access)
 * - Layer 2: document.cookie (First-Party with long max-age)
 * - Layer 3: IndexedDB (durable browser database not cleared by basic storage eviction)
 */

const DB_NAME = 'ej_identity_db';
const DB_VERSION = 1;
const STORE_NAME = 'identity_store';
const PID_KEY = 'LL_PID';
const COOKIE_NAME = 'ej_ll_pid';
const NAME_KEY = 'JUMP_PLAYER_NAME';
const COOKIE_PLAYER_NAME = 'ej_ll_pname';

// Cookie helper
function getCookie(name: string): string | null {
  try {
    if (typeof document === 'undefined') return null;
    const match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    if (match && match[1]) {
      const decoded = decodeURIComponent(match[1]).trim();
      if (decoded.length > 0) return decoded;
    }
  } catch (e) {}
  return null;
}

function setCookie(name: string, value: string) {
  try {
    if (typeof document === 'undefined') return;
    // 365 days max-age, SameSite=Lax
    const maxAge = 365 * 24 * 60 * 60;
    document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${maxAge}; SameSite=Lax`;
  } catch (e) {}
}

// IndexedDB helper: one shared connection (opening a new one per read/write leaked connections)
let identityDBPromise: Promise<IDBDatabase | null> | null = null;

function openIdentityDB(): Promise<IDBDatabase | null> {
  if (!identityDBPromise) {
    identityDBPromise = openIdentityDBConnection().then((db) => {
      if (!db) {
        identityDBPromise = null;
        return null;
      }
      const reset = () => { identityDBPromise = null; };
      db.onversionchange = () => { db.close(); reset(); };
      db.onclose = reset;
      return db;
    });
  }
  return identityDBPromise;
}

function openIdentityDBConnection(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof window === 'undefined' || !window.indexedDB) {
        return resolve(null);
      }
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (ev) => {
        const db = (ev.target as IDBOpenDBRequest).result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch (e) {
      resolve(null);
    }
  });
}

/** Reads a value, reporting a failed read separately from finding nothing. */
async function readIndexedDBValue(key: string): Promise<{ value: string | null; failed: boolean }> {
  try {
    const db = await openIdentityDB();
    if (!db) {
      return { value: null, failed: typeof window !== 'undefined' && !!window.indexedDB };
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(key);
        req.onsuccess = () => {
          resolve({ value: req.result && typeof req.result === 'string' ? req.result : null, failed: false });
        };
        req.onerror = () => resolve({ value: null, failed: true });
      } catch (e) {
        resolve({ value: null, failed: true });
      }
    });
  } catch (e) {
    return { value: null, failed: true };
  }
}

export async function getIndexedDBValue(key: string): Promise<string | null> {
  return (await readIndexedDBValue(key)).value;
}

export async function setIndexedDBValue(key: string, val: string): Promise<void> {
  try {
    const db = await openIdentityDB();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.put(val, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (e) {
        resolve();
      }
    });
  } catch (e) {}
}

/**
 * Synchronously retrieves PID from memory/localStorage or Cookie
 */
export function getStoredPlayerIdentifierSync(): string | null {
  // 1. Check safeStorage (localStorage)
  const local = safeStorage.getItem(PID_KEY);
  if (local && local.trim().length > 3) {
    // Ensure cookie is in sync
    setCookie(COOKIE_NAME, local);
    return local;
  }

  // 2. Check Cookie
  const cookie = getCookie(COOKIE_NAME);
  if (cookie && cookie.trim().length > 3) {
    // Restore to localStorage
    safeStorage.setItem(PID_KEY, cookie);
    return cookie;
  }

  return null;
}

// In-flight resolution shared by all callers. Without this, concurrent callers on a device with
// no stored PID (main.ts, lootlocker.ts module init, LootLockerAPI.init) each generated their own
// PID, which created two LootLocker accounts for one player (consecutive member IDs).
let pendingPidResolution: Promise<string> | null = null;

/**
 * Asynchronously restores or retrieves player identifier across all 3 layers.
 * If all layers are missing, performs a sanity check for existing player data (coins/inventory).
 * If existing data is found, preserves integrity and generates/restores reliably.
 * Concurrent calls share a single resolution so only one PID can ever be generated.
 */
export function resolvePlayerIdentifier(): Promise<string> {
  if (!pendingPidResolution) {
    pendingPidResolution = resolvePlayerIdentifierOnce().finally(() => {
      pendingPidResolution = null;
    });
  }
  return pendingPidResolution;
}

async function resolvePlayerIdentifierOnce(): Promise<string> {
  // 1. Try synchronous check (localStorage + Cookie)
  let pid = getStoredPlayerIdentifierSync();
  if (pid) {
    // Save to IndexedDB in background, keeping a different older identifier instead of losing it
    const syncedPid = pid;
    readIndexedDBValue(PID_KEY).then(({ value: stored, failed }) => {
      diag.idb = failed ? 'err' : !stored ? 'none' : stored === syncedPid ? 'same' : 'diff';
      if (stored && stored !== syncedPid) {
        safeStorage.setItem(PID_DIFF_KEY, String(Date.now()));
        setIndexedDBValue(PREV_PID_KEY, stored).catch(() => {});
      }
      setIndexedDBValue(PID_KEY, syncedPid).catch(() => {});
    }).catch(() => {});
    return pid;
  }

  // 2. Check IndexedDB (retry a failed read once: a new identifier here would orphan the account)
  let idbRead = await readIndexedDBValue(PID_KEY);
  if (idbRead.failed) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    idbRead = await readIndexedDBValue(PID_KEY);
  }
  const idbPid = idbRead.value;
  diag.idb = idbRead.failed ? 'err' : idbPid ? 'same' : 'none';
  if (idbPid && idbPid.trim().length > 3) {
    console.log('[Identity] Restored player identifier from IndexedDB:', idbPid);
    diag.source = 'i';
    safeStorage.setItem(PID_KEY, idbPid);
    setCookie(COOKIE_NAME, idbPid);
    return idbPid;
  }

  // Re-check: another code path may have persisted a PID while IndexedDB was being read
  const latePid = getStoredPlayerIdentifierSync();
  if (latePid) return latePid;

  // 3. If truly missing everywhere, check if user already has game progress (coins, inventory, PB)
  const existingCoins = secureStorage.getItem<number>('JUMP_TOTAL_COINS', 0);
  const existingPB = secureStorage.getItem<any>('EternalJumper_PB', null); // RankingAPI.pbKey

  // Generate new PID, recording what this device still knew at that moment
  diag.source = 'n';
  safeStorage.setItem(PID_ORIGIN_KEY, [
    Date.now(),
    safeStorage.getItem('LL_SYS_PLAYER_ID') || '-',
    existingCoins >= 100 ? 1 : 0,
    existingPB && existingPB.alt > 0 ? 1 : 0,
    diag.idb,
    describeContext(),
  ].join('|'));
  const newPid = safeCrypto.generateRandomId('p');
  safeStorage.setItem(PID_KEY, newPid);
  setCookie(COOKIE_NAME, newPid);
  setIndexedDBValue(PID_KEY, newPid).catch(() => {});

  if (existingCoins >= 100 || (existingPB && existingPB.alt > 0)) {
    console.warn('[Identity] User has previous data but PID was lost. Flagged recovery mode.');
    safeStorage.setItem('LL_IS_DUPLICATE_BUG', 'true');
  }

  return newPid;
}

// ---------- Reset diagnostics ----------
// Sent as `diag` in coin leaderboard metadata (submitted after every game), so why an account was
// re-created can be read from the board. Metadata is public: coarse values and member IDs only,
// never the player identifier. Kept off the score boards so a metadata size limit can't cost a record.
const PID_ORIGIN_KEY = 'EJ_PID_ORIGIN';
const PREV_PID_KEY = 'LL_PID_PREV';
const PID_DIFF_KEY = 'EJ_PID_DIFF_AT';

// Taken at module load, before getStoredPlayerIdentifierSync() heals the layers from each other
const bootHadLocal = !!safeStorage.getItem(PID_KEY);
const bootHadCookie = !!getCookie(COOKIE_NAME);
const diag = {
  source: bootHadLocal ? 'l' : bootHadCookie ? 'c' : '?',
  idb: '?',
  persisted: '?',
};

function describeContext(): string {
  try {
    const ua = navigator.userAgent || '';
    const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    const os = isIOS ? 'ios' : /Android/.test(ua) ? 'android' : /Mac OS X/.test(ua) ? 'mac' : /Windows/.test(ua) ? 'win' : 'other';
    const browser = /\bLine\//.test(ua) ? 'line'
      : /Instagram/.test(ua) ? 'ig'
      : /FBAN|FBAV/.test(ua) ? 'fb'
      : /Twitter|TwitterAndroid/.test(ua) ? 'x'
      : /CriOS|Chrome\//.test(ua) ? 'chrome'
      : /FxiOS|Firefox\//.test(ua) ? 'firefox'
      : /Safari\//.test(ua) ? 'safari'
      : 'other';
    const standalone = (navigator as any).standalone === true || !!window.matchMedia?.('(display-mode: standalone)').matches;
    return `${os}.${browser}.${standalone ? 'app' : 'tab'}`;
  } catch (e) {
    return '?';
  }
}

/**
 * Compact reset diagnostics for coin metadata. s/l/i/x/p describe this page load (source layer, layers
 * present, IndexedDB state, context, persisted); o and f outlive it: o = the identifier's creation
 * "time|old member ID|had coins|had PB|IndexedDB state|context", f = when IndexedDB last disagreed.
 */
export function getIdentityDiag(): string {
  const layers = (bootHadLocal ? 'l' : '-') + (bootHadCookie ? 'c' : '-');
  const origin = safeStorage.getItem(PID_ORIGIN_KEY) || '';
  const diffAt = safeStorage.getItem(PID_DIFF_KEY) || '';
  // b = password backup: offered, saved, restored from a password (keys of password-backup.ts, which imports this module)
  const pid = getStoredPlayerIdentifierSync();
  const flag = (key: string) => (pid && safeStorage.getItem(key) === pid ? '1' : '0');
  const backup = flag('EJ_PW_OFFERED') + flag('EJ_PW_SAVED') + flag('EJ_PW_RESTORED');
  const rescue = safeStorage.getItem('EJ_AUTO_RESCUE') || '-';
  return `s=${diag.source};l=${layers};i=${diag.idb};x=${describeContext()};p=${diag.persisted};o=${origin};f=${diffAt};b=${backup};r=${rescue}`;
}

/**
 * Asks the browser not to evict this site's storage. Skipped on Firefox, which shows a permission
 * prompt for it; the other browsers decide silently.
 */
export async function requestPersistentStorage(): Promise<void> {
  try {
    const storage = navigator.storage;
    if (!storage || !storage.persisted) return;
    let persisted = await storage.persisted();
    if (!persisted && storage.persist && !/Firefox\//.test(navigator.userAgent)) {
      persisted = await storage.persist();
    }
    diag.persisted = persisted ? '1' : '0';
  } catch (e) {}
}

/**
 * Saves player identifier across all 3 storage layers simultaneously.
 */
export function persistPlayerIdentifier(pid: string): void {
  if (!pid) return;
  safeStorage.setItem(PID_KEY, pid);
  setCookie(COOKIE_NAME, pid);
  setIndexedDBValue(PID_KEY, pid).catch(() => {});
}

/**
 * Synchronously retrieves stored player name with multi-layer fallback
 */
export function getStoredPlayerNameSync(): string | null {
  const local = safeStorage.getItem(NAME_KEY);
  if (local && local.trim().length >= 5) {
    setCookie(COOKIE_PLAYER_NAME, local);
    return local;
  }

  const cookie = getCookie(COOKIE_PLAYER_NAME);
  if (cookie && cookie.trim().length >= 5) {
    safeStorage.setItem(NAME_KEY, cookie);
    return cookie;
  }

  return null;
}

/**
 * Persists player name across all 3 layers (localStorage, Cookie, IndexedDB)
 */
export function persistPlayerName(name: string): void {
  if (!name) return;
  safeStorage.setItem(NAME_KEY, name);
  setCookie(COOKIE_PLAYER_NAME, name);
  setIndexedDBValue(NAME_KEY, name).catch(() => {});
}

const COINS_KEY = 'JUMP_TOTAL_COINS';

// Resolved by main.ts once the startup coin restoration has been applied to game state.
// Anything that raises coins outside of gameplay must wait for this to avoid double-counting.
let resolveBootCoinsReady: () => void = () => {};
export const bootCoinsReady: Promise<void> = new Promise((resolve) => { resolveBootCoinsReady = resolve; });
export function markBootCoinsRestored(): void {
  resolveBootCoinsReady();
}
const COOKIE_COINS_NAME = 'ej_total_coins';

/**
 * Synchronously retrieves total coins from localStorage or Cookie (whichever is higher),
 * scanning all legacy key names.
 */
export function getStoredTotalCoinsSync(): number {
  let localCoins = secureStorage.getItem<number>(COINS_KEY, 0);

  // Scan all legacy key variations across localStorage
  const legacyKeys = ['JUMP_TOTAL_COINS', 'totalCoins', 'EJ_TOTAL_COINS', 'ej_total_coins', 'COINS_TOTAL', 'jump_coins'];
  for (const k of legacyKeys) {
    try {
      const v = safeStorage.getItem(k);
      if (v) {
        const n = parseInt(v, 10);
        if (!isNaN(n) && n > localCoins) localCoins = n;
      }
    } catch (e) {}
  }
  
  let cookieCoins = 0;
  const rawCookie = getCookie(COOKIE_COINS_NAME);
  if (rawCookie) {
    const parsed = parseInt(rawCookie, 10);
    if (!isNaN(parsed) && parsed > 0) {
      cookieCoins = parsed;
    }
  }

  const bestSync = Math.max(localCoins, cookieCoins);
  if (bestSync > localCoins) {
    secureStorage.setItem(COINS_KEY, bestSync);
  }
  if (bestSync > cookieCoins && bestSync > 0) {
    setCookie(COOKIE_COINS_NAME, String(bestSync));
  }
  return bestSync;
}

/**
 * Asynchronously resolves total coins across all 3 layers (localStorage, Cookie, IndexedDB)
 * and shop inventory lower-bound heuristics (itemPrices: shop item id -> unlock price).
 */
export async function resolveTotalCoinsAsync(itemPrices: Record<string, number> = {}): Promise<number> {
  let syncMax = getStoredTotalCoinsSync();

  // 1. Check shop inventory lower-bound price heuristics
  try {
    const inv = secureStorage.getItem<Record<string, boolean>>('JUMP_INVENTORY', {});
    if (inv && typeof inv === 'object') {
      for (const [id, unlocked] of Object.entries(inv)) {
        if (unlocked && itemPrices[id] && itemPrices[id] > syncMax) {
          console.log(`[Identity] Inferred minimum total coins (${itemPrices[id]}) from unlocked shop item: ${id}`);
          syncMax = itemPrices[id];
        }
      }
    }
  } catch (e) {}

  // 2. Check IndexedDB
  try {
    const idbRaw = await getIndexedDBValue(COINS_KEY);
    if (idbRaw) {
      const idbCoins = parseInt(idbRaw, 10);
      if (!isNaN(idbCoins) && idbCoins > syncMax) {
        console.log('[Identity] Restored total coins from IndexedDB:', idbCoins);
        syncMax = idbCoins;
      }
    }
  } catch (e) {}

  if (syncMax > 0) {
    persistTotalCoins(syncMax);
  }
  return syncMax;
}

/**
 * Persists total coins across all 3 storage layers simultaneously (localStorage, Cookie, IndexedDB)
 */
export function persistTotalCoins(coins: number): void {
  const currentBest = getStoredTotalCoinsSync();
  const safeCoins = Math.max(Math.floor(coins || 0), currentBest);
  
  secureStorage.setItem(COINS_KEY, safeCoins);
  setCookie(COOKIE_COINS_NAME, String(safeCoins));
  setIndexedDBValue(COINS_KEY, String(safeCoins)).catch(() => {});
}

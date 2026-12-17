import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { buildResult, type RawItem } from './ranking-check-lib';

const out = process.argv[2] || 'ranking-check.json';
const appVersion: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

async function fetchBoard(domain: string, token: string, id: string): Promise<RawItem[]> {
  const base = `https://${domain}.api.lootlocker.io/game/leaderboards/${encodeURIComponent(id)}/list?count=2000`;
  const items: RawItem[] = [];
  let after: string | number | null = null;
  for (let page = 0; page < 200; page++) {
    const r = await fetch(after ? `${base}&after=${after}` : base, { headers: { 'x-session-token': token } });
    if (!r.ok) throw new Error(`leaderboard ${id} HTTP ${r.status}`);
    const d: any = await r.json();
    if (!d.items || d.items.length === 0) break;
    items.push(...d.items);
    const next = d.pagination?.next_cursor;
    if (!next) break;
    after = next;
  }
  return items;
}

async function main() {
  const key = process.env.VITE_LOOTLOCKER_API_KEY;
  if (!key) throw new Error('VITE_LOOTLOCKER_API_KEY is not set');
  const domain = process.env.VITE_LOOTLOCKER_DOMAIN_KEY || '83ib54ok';
  const hId = process.env.VITE_LOOTLOCKER_LEADERBOARD_ID || 'hct2';
  const tId = process.env.VITE_LOOTLOCKER_TA_LEADERBOARD_ID || 'tatk';
  const s = await fetch(`https://${domain}.api.lootlocker.io/game/v2/session/guest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ game_key: key, player_identifier: 'ranking-check-bot', game_version: appVersion }),
  });
  if (!s.ok) throw new Error(`session HTTP ${s.status}`);
  const token = ((await s.json()) as any).session_token;
  if (!token) throw new Error('no session token');
  const height = await fetchBoard(domain, token, hId);
  const ta = await fetchBoard(domain, token, tId);
  return buildResult(height, ta, appVersion);
}

function summary(r: any): string {
  if (r.status === 'error') return `Ranking check: ERROR - ${r.error}`;
  const b = (n: string, x: any) => `${n}: raw ${x.rawCount}, shown ${x.shownCount}, duplicates ${x.duplicates.length}, suspects ${x.suspects.length}, unlisted rescue ids ${x.unlistedAutoRescueIds.reduce((a: number, y: any) => a + y.ids.length, 0)}`;
  return `Ranking check: ${r.status.toUpperCase()} (v${r.appVersion})\n${b('height', r.boards.height)}\n${b('ta', r.boards.ta)}`;
}

main().then(r => r, e => ({ checkedAt: new Date().toISOString(), appVersion, status: 'error', error: String(e?.message || e) }))
  .then(r => {
    writeFileSync(out, JSON.stringify(r, null, 2));
    const text = summary(r);
    console.log(text);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### Ranking duplicate check\n\n```\n' + text + '\n```\n');
  })
  .catch(e => { console.log('Ranking check failed to write output:', String(e?.message || e)); })
  .finally(() => process.exit(0));

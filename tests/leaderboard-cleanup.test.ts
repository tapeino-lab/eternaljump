import { describe, it, expect } from 'vitest';
import { cleanupLeaderboard } from '../src/leaderboard-cleanup';
import { compareScoreRanking, compareTARanking } from '../src/lootlocker';

const same = (a: any, b: any) => a.alt === b.alt && a.coins === b.coins;

describe('leaderboard cleanup (display only)', () => {
  it('hides leftover test entries', () => {
    const rows = [{ id: '63551639', alt: 144000, coins: 30 }, { id: '1', alt: 100000, coins: 1 }, { id: '63582745', alt: 100, coins: 100 }];
    expect(cleanupLeaderboard(rows, compareScoreRanking, same).map(r => r.id)).toEqual(['1']);
  });

  it('hides the dev preview accounts', () => {
    const rows = ['63566652', '63568691', '63572287', '63598365', '63595435', '1'].map(id => ({ id, alt: 1000, coins: 1 }));
    expect(cleanupLeaderboard(rows, compareScoreRanking, same).map(r => r.id)).toEqual(['1']);
  });

  it('keeps only the best row of a same-player group', () => {
    const rows = [
      { id: '63090777', n: 'LTU TT', alt: 144000, coins: 101, ts: 0 },
      { id: '63090778', n: 'LTU TT', alt: 144000, coins: 83, ts: 0 },
      { id: '777', n: 'LTU TT', alt: 50000, coins: 1, ts: 0 }, // same name, not in the group: kept
    ];
    expect(cleanupLeaderboard(rows, compareScoreRanking, same).map(r => r.id)).toEqual(['63090777', '777']);
  });

  it('collapses the USA SN pair re-audited on 2026-10-06 (same run re-sent)', () => {
    const rows = [
      { id: '63579136', alt: 114316, coins: 61, ts: 1790664995911 },
      { id: '63579143', alt: 114316, coins: 61, ts: 1790665103327 },
    ];
    expect(cleanupLeaderboard(rows, compareScoreRanking, same).map(r => r.id)).toEqual(['63579143']);
  });

  it('prefers the newest account when records are identical (JPN YN after rescue)', () => {
    const rows = [
      { id: '63534284', alt: 144000, coins: 148, ts: 1790829007411 },
      { id: '63590557', alt: 144000, coins: 148, ts: 1791200000000 },
    ];
    expect(cleanupLeaderboard(rows, compareScoreRanking, same).map(r => r.id)).toEqual(['63590557']);
  });

  it('keeps the better old record until the rescue is applied', () => {
    const rows = [
      { id: '63534284', alt: 144000, coins: 148, ts: 1 },
      { id: '63590557', alt: 144000, coins: 119, ts: 2 },
    ];
    expect(cleanupLeaderboard(rows, compareScoreRanking, same).map(r => r.id)).toEqual(['63534284']);
  });

  it('collapses the accounts found in the 2026-12-06 audit', () => {
    const rows = [
      { id: '63565812', alt: 107554, coins: 34 },
      { id: '64134165', alt: 85403, coins: 51 },
      { id: '64186035', alt: 80943, coins: 43 },
      { id: '64081725', alt: 144000, coins: 165 },
      { id: '64184713', alt: 144000, coins: 118 },
    ];
    expect(cleanupLeaderboard(rows, compareScoreRanking, same).map(r => r.id)).toEqual(['63565812', '64081725']);
  });
});

describe('name-based merge (AUTO_RESCUE_NAMES)', () => {
  it('collapses every JPN YN row into the best one, ignoring other names', () => {
    const rows = [
      { id: '900', n: 'JPN YN', alt: 100000, coins: 10, ts: 0 },
      { id: '901', n: 'JPN YN', alt: 144000, coins: 165, ts: 0 },
      { id: '902', n: 'JPN YN', alt: 90000, coins: 1, ts: 0 },
      { id: '903', n: 'JPN AB', alt: 1000, coins: 1, ts: 0 },
    ];
    expect(cleanupLeaderboard(rows, compareScoreRanking, same).map(r => r.id)).toEqual(['901', '903']);
  });

  it('collapses JPN WW rows of two ids into one', () => {
    const rows = [
      { id: '63103795', n: 'JPN WW', alt: 144000, coins: 290, ts: 0 },
      { id: '64253540', n: 'JPN WW', alt: 144000, coins: 290, ts: 0 },
    ];
    expect(cleanupLeaderboard(rows, compareScoreRanking, same).map(r => r.id)).toEqual(['64253540']);
  });

  it('keeps the newest account when the records are equal', () => {
    const rows = [
      { id: '900', n: 'JPN YN', alt: 144000, coins: 165, ts: 0 },
      { id: '905', n: 'JPN YN', alt: 144000, coins: 165, ts: 0 },
    ];
    expect(cleanupLeaderboard(rows, compareScoreRanking, same).map(r => r.id)).toEqual(['905']);
  });

  // 2026-12-17: listed IDs (SAME_PLAYER_GROUPS) and a new unlisted account must end up in one group
  it('merges listed JPN YN IDs with a new unlisted account (TIME ATTACK)', () => {
    const rows = [
      { id: '64217103', n: 'JPN YN', time: 71333.67, alt: 144000, coins: 97, ts: 3 },
      { id: '64184713', n: 'JPN YN', time: 71974, alt: 144000, coins: 165, ts: 2 },
      { id: '63718778', n: 'JPN YN', time: 71974, alt: 144000, coins: 93, ts: 1 },
      { id: '1', n: 'JPN AB', time: 80000, alt: 144000, coins: 1, ts: 0 },
    ];
    expect(cleanupLeaderboard(rows, compareTARanking, (a, b) => a.time === b.time).map(r => r.id)).toEqual(['64217103', '1']);
  });

  it('merges listed JPN YN IDs with a new unlisted account (HEIGHT, equal records -> newest)', () => {
    const rows = [
      { id: '64217103', n: 'JPN YN', alt: 144000, coins: 165, ts: 3 },
      { id: '64184713', n: 'JPN YN', alt: 144000, coins: 165, ts: 2 },
      { id: '63534284', n: 'JPN YN', alt: 144000, coins: 148, ts: 1 },
    ];
    expect(cleanupLeaderboard(rows, compareScoreRanking, same).map(r => r.id)).toEqual(['64217103']);
  });

  // 2026-12-20: an ID group with one row in a name group pulls in its other-named accounts
  it('merges JPN WW with its new account that is still named JPN J4', () => {
    const rows = [
      { id: '63103795', n: 'JPN WW', alt: 144000, coins: 290, ts: 1 },
      { id: '64253540', n: 'JPN J4', alt: 108820, coins: 46, ts: 2 },
      { id: '62803817', n: 'JPN J4', alt: 110341, coins: 42, ts: 0 },
    ];
    expect(cleanupLeaderboard(rows, compareScoreRanking, same).map(r => r.id)).toEqual(['63103795', '62803817']);
  });
});

import { describe, it, expect } from 'vitest';
import { isFreshAccountOrigin, selectMaxCoins, selectBestPB, selectBestTA } from '../src/lootlocker';

const e = (member_id: string, name: string, meta: any, score = 0) => ({ member_id, score, player: { name }, metadata: JSON.stringify(meta) });

describe('auto rescue helpers', () => {
  it('age guard', () => {
    const now = 1_000_000_000_000;
    expect(isFreshAccountOrigin(`${now - 1000}|-|0|0|x|y`, now)).toBe(true);
    expect(isFreshAccountOrigin(`${now - 8 * 86400000}|-`, now)).toBe(false);
    expect(isFreshAccountOrigin('', now)).toBe(false);
    expect(isFreshAccountOrigin(null, now)).toBe(false);
  });

  it('max coins among same-name others', () => {
    const items = [
      e('1', 'JPN YN', { coins: 100 }), e('2', 'JPN YN', { coins: 500 }),
      e('3', 'JPN YN', { coins: 9999 }), e('4', 'JPN AB', { coins: 70000 }),
      { member_id: '5', score: 800, player: {}, metadata: JSON.stringify({ name: 'JPN YN', coins: 800 }) },
    ];
    expect(selectMaxCoins(items, 'JPN YN', '3')).toBe(800);
    expect(selectMaxCoins(items, 'NOPE', '3')).toBe(0);
  });

  it('best PB by ranking', () => {
    const items = [
      e('1', 'JPN YN', { alt: 100000, coins: 5, time: 90 }),
      e('2', 'JPN YN', { alt: 144000, coins: 160, time: 120 }),
      e('3', 'JPN YN', { alt: 144000, coins: 165, time: 117 }),
      e('4', 'JPN YN', { alt: 144000, coins: 999, time: 1 }), // own
    ];
    expect(selectBestPB(items, 'JPN YN', '4')).toEqual({ alt: 144000, coins: 165, time: 117 });
    expect(selectBestPB([], 'JPN YN', '4')).toBeNull();
  });

  it('best TA is the smallest time', () => {
    const items = [
      e('1', 'JPN YN', { time: 80000, alt: 144000, coins: 90 }),
      e('2', 'JPN YN', { time: 71974, alt: 144000, coins: 93 }),
      e('3', 'JPN XX', { time: 1000 }),
    ];
    expect(selectBestTA(items, 'JPN YN', '9')).toEqual({ time: 71974, alt: 144000, coins: 93 });
    expect(selectBestTA(items, 'JPN YN', '2')?.time).toBe(80000);
  });
});

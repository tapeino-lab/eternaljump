import { describe, it, expect } from 'vitest';
import { checkBoard, classifyBoard, buildResult } from '../scripts/ranking-check-lib';

const h = (id: string, name: string, alt: number, coins: number, ts = 1000, extra: any = {}) => ({
  member_id: id, rank: 1, score: alt * 1000 + coins, player: { name }, metadata: JSON.stringify({ alt, coins, ts, t: 100, ...extra }),
});
const row = (id: string, n: string, alt: number, coins: number, rank = 1) => ({ id, n, alt, coins, time: 0, ts: 0, d: false, rank });

describe('ranking check', () => {
  it('clean board is ok', () => {
    const r = buildResult([h('1', 'AAA', 100, 5), h('2', 'BBB', 90, 5)], [], 'x');
    expect(r.status).toBe('ok');
    expect(r.boards.height.shownCount).toBe(2);
  });
  it('JPN YN listed + unlisted id merge, reported as unlisted', () => {
    const b = checkBoard([h('64184713', 'JPN YN', 100, 5), h('99999999', 'JPN YN', 100, 5, 2000)], 'height');
    expect(b.shownCount).toBe(1);
    expect(b.duplicates).toHaveLength(0);
    expect(b.unlistedAutoRescueIds).toEqual([{ name: 'JPN YN', ids: ['99999999'] }]);
  });
  it('two rows of a same-player group is a duplicate (classifier)', () => {
    const rows = [row('63103831', 'ENG EK', 100, 1, 1), row('63103832', 'ENG EK', 90, 1, 2)];
    const b = classifyBoard(rows as any, 'height', rows as any);
    expect(b.duplicates).toHaveLength(1);
    expect(b.duplicates[0].ids).toEqual(['63103831', '63103832']);
  });
  it('hidden id is a duplicate (classifier)', () => {
    const rows = [row('63551639', 'TEST', 10, 0)];
    expect(classifyBoard(rows as any, 'height', rows as any).duplicates[0].kind).toBe('hidden-id');
  });
  it('hidden id is removed by the display pipeline', () => {
    expect(checkBoard([h('63551639', 'TEST', 10, 0)], 'height').shownCount).toBe(0);
  });
  it('same name, different ids, identical record is a suspect', () => {
    const items = [h('1', 'ZZZ', 100, 5), h('2', 'ZZZ', 100, 5, 2000)];
    const b = checkBoard(items, 'height');
    expect(b.suspects).toHaveLength(1);
    expect(b.suspects[0].ids.sort()).toEqual(['1', '2']);
    expect(buildResult(items, [], 'x').status).toBe('suspect');
  });
  it('same name, different records is ok', () => {
    expect(buildResult([h('1', 'ZZZ', 100, 5), h('2', 'ZZZ', 90, 5)], [], 'x').status).toBe('ok');
  });
  it('TA board uses centisecond equality', () => {
    const t = (id: string, ms: number) => ({ member_id: id, rank: 1, score: ms, player: { name: 'TTT' }, metadata: '{}' });
    expect(checkBoard([t('1', 60001), t('2', 60005)], 'ta').suspects).toHaveLength(1);
    expect(checkBoard([t('1', 60001), t('2', 60500)], 'ta').suspects).toHaveLength(0);
  });
});

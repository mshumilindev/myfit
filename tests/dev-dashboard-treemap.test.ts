import { describe, expect, it } from 'vitest';
import {
  MIN_ITEMS,
  mergeSmall,
  shouldCluster,
  squarify,
  squareSize,
  // @ts-expect-error plain ESM without types
} from '../devflow/dashboard/ui/treemap.js';

const groups = (...sizes: number[]) =>
  new Map<string, number[]>(sizes.map((n, k) => [`t${k}`, Array.from({ length: n }, (_, i) => i)]));

describe('treemap clusters (owner 29.11)', () => {
  it('stays a plain list below the item floor or with fewer than 2 real topics', () => {
    expect(shouldCluster(groups(30, 20))).toBe(false); // 50 < 60
    expect(shouldCluster(groups(100, 2, 2))).toBe(false); // only one topic with 4+
    expect(MIN_ITEMS).toBe(60);
  });
  it('clusters a big category with 2+ real topics', () => {
    expect(shouldCluster(groups(180, 60, 8, 1))).toBe(true);
  });
  it('tile area follows the item count and tiles cover the whole box without overlap', () => {
    const r = squarify(
      [
        { key: 'a', value: Math.sqrt(140) },
        { key: 'b', value: Math.sqrt(40) },
        { key: 'c', value: Math.sqrt(5) },
      ],
      400,
      200,
    );
    const area = (k: string) => {
      const t = r.find((x: { key: string }) => x.key === k);
      return t.w * t.h;
    };
    expect(area('a')).toBeGreaterThan(area('b'));
    expect(area('b')).toBeGreaterThan(area('c'));
    const sum = r.reduce((s: number, t: { w: number; h: number }) => s + t.w * t.h, 0);
    expect(Math.round(sum)).toBe(400 * 200);
  });
  it('square size shrinks as the count grows and every square fits', () => {
    const small = squareSize(6, 120, 90).size;
    const big = squareSize(140, 270, 150).size;
    expect(small).toBeGreaterThan(big);
    expect(big).toBeGreaterThanOrEqual(3);
  });
  it('folds topics below 4 items into one Smaller topics tile and keeps every item', () => {
    const m = mergeSmall(groups(50, 9, 3, 1, 2));
    expect([...m.keys()]).toEqual(['t0', 't1', 'Smaller topics']);
    expect(m.get('Smaller topics')).toHaveLength(6);
    const total = [...m.values()].reduce((s: number, l: number[]) => s + l.length, 0);
    expect(total).toBe(65);
  });
  it('adds no Smaller topics tile when every topic is big enough', () => {
    expect([...mergeSmall(groups(8, 5)).keys()]).toEqual(['t0', 't1']);
  });
});

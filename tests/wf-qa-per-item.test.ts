/** Owner 29.11 (always): every development item has its own live-QA item; it blocks the next development item until
 *  it passes, needs screenshots and the verifier's PASS, and is never outdated by later work. */
import { describe, expect, it } from 'vitest';
import { reduce, nextItem, staleItems, qaOpenFor } from '../devflow/core/wf-core.mjs';

const ev = (e: object) => e as never;
const base = () =>
  reduce(
    reduce({ items: [], stall: 0, parked: [] } as never, ev({ type: 'start', ts: 1, task: 'T' })),
    ev({ type: 'qapolicy', ts: 2, since: 0 }),
  );
const add = (s: never, id: string, ts: number) =>
  reduce(s, ev({ type: 'add', ts, item: id, kind: 'step', text: `work ${id}` }));

describe('per-item Development QA', () => {
  it('every development item gets qa.<id>; pipeline items and locked ones do not', () => {
    let s: never = add(base(), 'D1', 3);
    s = reduce(
      s,
      ev({
        type: 'add',
        ts: 4,
        item: 'L.1',
        kind: 'extra',
        text: 'x',
        locked: true,
        ownerWord: 'bud',
      }),
    );
    s = reduce(
      s,
      ev({ type: 'add', ts: 5, item: 'tests.9', kind: 'step', stage: 'Tests', text: 't' }),
    );
    const ids = (s as { items: { id: string }[] }).items.map((i) => i.id);
    expect(ids).toContain('qa.D1');
    expect(ids).not.toContain('qa.L.1');
    expect(ids).not.toContain('qa.tests.9');
  });

  it('a finished item is QA-ed before the next development item starts', () => {
    let s: never = add(add(base(), 'D1', 3), 'D2', 4);
    s = reduce(s, ev({ type: 'doing', ts: 5, item: 'D1' }));
    s = reduce(s, ev({ type: 'done', ts: 6, item: 'D1', evidence: 'x' }));
    expect(nextItem(s)?.id).toBe('qa.D1');
    expect(() => reduce(s, ev({ type: 'doing', ts: 7, item: 'D2' }))).toThrow(/live QA/);
    s = reduce(s, ev({ type: 'doing', ts: 7, item: 'qa.D1' }));
    expect(() =>
      reduce(s, ev({ type: 'done', ts: 8, item: 'qa.D1', evidence: 'looks fine' })),
    ).toThrow(/screenshots/);
    expect(() =>
      reduce(s, ev({ type: 'done', ts: 8, item: 'qa.D1', evidence: 'screenshot a.png' })),
    ).toThrow(/design board/);
    expect(() =>
      reduce(s, ev({ type: 'done', ts: 8, item: 'qa.D1', evidence: 'screenshot a.png vs design' })),
    ).toThrow(/verifier/);
    s = reduce(
      s,
      ev({
        type: 'done',
        ts: 8,
        item: 'qa.D1',
        evidence: 'screenshot a.png vs design board, verifier PASS',
      }),
    );
    expect(qaOpenFor(s)).toEqual([]);
    expect(() => reduce(s, ev({ type: 'doing', ts: 9, item: 'D2' }))).not.toThrow();
  });

  it('its QA cannot start before the item is done, and later work never makes a finished QA outdated', () => {
    let s: never = add(base(), 'D1', 3);
    expect(() => reduce(s, ev({ type: 'doing', ts: 4, item: 'qa.D1' }))).toThrow(/finish D1/);
    s = reduce(s, ev({ type: 'doing', ts: 4, item: 'D1' }));
    s = reduce(s, ev({ type: 'done', ts: 5, item: 'D1', evidence: 'x' }));
    s = reduce(s, ev({ type: 'doing', ts: 6, item: 'qa.D1' }));
    s = reduce(
      s,
      ev({
        type: 'done',
        ts: 7,
        item: 'qa.D1',
        evidence: 'screenshot a.png vs design board, verifier PASS',
      }),
    );
    s = add(s, 'D2', 100);
    expect(staleItems(s).map((i: { id: string }) => i.id)).not.toContain('qa.D1');
  });
});

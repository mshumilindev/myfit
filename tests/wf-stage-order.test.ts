/** Strict category order: the next category/feature never starts before the previous one is fully done. */
import { describe, expect, it } from 'vitest';
import { reduce, nextItem, stageList, blockingStage } from '../devflow/core/wf-core.mjs';
import { decideStop as realDecideStop } from '../devflow/core/wf-stop.mjs';

const withWatchdog = (f: (a: never) => unknown) => (a: { state?: object }) =>
  f({ ...a, state: a.state && { watchdog: { trigger: 't' }, ...a.state } } as never) as {
    block: boolean;
    reason: string;
  };
const decideStop = withWatchdog(realDecideStop as never);

const item = (id: string, stage: string, status = 'todo', extra: object = {}) => ({
  id,
  text: id,
  kind: 'step',
  stage,
  status,
  ...extra,
});
const base = (items: object[]) => ({
  task: { id: 'T', title: 't', ts: 1 },
  items,
  stall: 0,
  parked: [],
});

describe('stage order', () => {
  it('lists features after Development in the order added, before Tests', () => {
    const items = [item('t', 'Tests'), item('b', 'Development · B'), item('a', 'Development · A')];
    expect(stageList(items)).toEqual(['Development · B', 'Development · A', 'Tests']);
  });

  it('refuses to start an item while an earlier category has open work', () => {
    const s = base([item('a1', 'Development · A'), item('b1', 'Development · B')]);
    expect(blockingStage(s.items as never, s.items[1] as never)?.stage).toBe('Development · A');
    expect(() => reduce(s as never, { type: 'doing', ts: 2, item: 'b1' } as never)).toThrow(
      /не можна починати/,
    );
    const ok = reduce(s as never, { type: 'doing', ts: 2, item: 'a1' } as never);
    expect(nextItem(ok as never)?.id).toBe('a1');
  });

  it('force and owner extra items are exempt; blocked items do not hold the gate', () => {
    const s = base([
      item('a1', 'Development · A', 'blocked'),
      item('b1', 'Development · B'),
      item('R.1', 'Tests', 'todo', { kind: 'extra' }),
    ]);
    expect(() => reduce(s as never, { type: 'doing', ts: 2, item: 'b1' } as never)).not.toThrow();
    expect(() => reduce(s as never, { type: 'doing', ts: 2, item: 'R.1' } as never)).not.toThrow();
  });

  it('closing the last item of a category sets the boundary; the stop is allowed only there', () => {
    let s: unknown = base([
      item('a1', 'Development · A', 'doing'),
      item('a2', 'Development · A'),
      item('b1', 'Development · B'),
    ]);
    s = reduce(s as never, { type: 'done', ts: 2, item: 'a1', evidence: 'x' } as never);
    expect(decideStop({ state: s as never, mtimeMs: Date.now() }).block).toBe(true);
    // the next development item starts only after Development QA PASS (owner rule 29.11)
    expect(() => reduce(s as never, { type: 'doing', ts: 3, item: 'a2' } as never)).toThrow(
      /Development QA/,
    );
    s = { ...(s as object), qaPending: false };
    s = reduce(s as never, { type: 'doing', ts: 3, item: 'a2' } as never);
    s = reduce(s as never, { type: 'done', ts: 4, item: 'a2', evidence: 'x' } as never);
    expect((s as { boundary: { stage: string } }).boundary.stage).toBe('Development · A');
    const d = decideStop({ state: s as never, mtimeMs: Date.now() });
    expect(d.block).toBe(false);
    expect(d.reason).toMatch(/boundary/);
  });
});

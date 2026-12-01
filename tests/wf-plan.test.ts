import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs
import { planOf } from '../devflow/bin/wf-snapshot.mjs';

const it_ = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  status,
  text: `step ${id}`,
  stage: 'Development',
  ...extra,
});

describe('plan behind the In progress card (R.223)', () => {
  it('lists only steps the chat can do alone, in order, without duplicates', () => {
    const items = [
      it_('a', 'done'),
      it_('b', 'doing'),
      it_('c', 'todo'),
      it_('c', 'todo'),
      it_('d', 'todo', { locked: true }),
      it_('e', 'blocked'),
      it_('f', 'todo', { optional: true }),
      it_('g', 'todo', { needsApproval: true }),
      it_('x', 'todo', { stage: 'Deploy prod' }),
    ];
    const p = planOf(items);
    expect(p.steps.map((s: { id: string }) => s.id)).toEqual(['c']);
    expect(p.total).toBe(1);
  });
  it('re-proof steps join the plan, and a new scan never doubles them', () => {
    const items = [it_('t', 'done'), it_('u', 'todo')];
    const p = planOf(items, new Set(['t']));
    expect(p.steps.map((s: { id: string }) => s.id).sort()).toEqual(['t', 'u']);
    expect(planOf(items, new Set(['t'])).total).toBe(2);
  });
  it('previews at most six steps but counts them all', () => {
    const items = Array.from({ length: 9 }, (_, k) => it_(`s${k}`, 'todo'));
    const p = planOf(items);
    expect(p.total).toBe(9);
    expect(p.steps).toHaveLength(6);
  });
});

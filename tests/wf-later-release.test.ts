import { describe, expect, it } from 'vitest';
import { reduce, isLockedNow } from '../devflow/core/wf-core.mjs';

type It = {
  id: string;
  text?: string;
  kind?: string;
  status: string;
  stage?: string;
  locked?: boolean;
  lane?: string;
  optional?: boolean;
  qaOf?: string;
};
type S = { items: It[]; qaPerItem?: boolean; task?: unknown; stall?: number; parked?: unknown[] };

const base = (): S => ({
  task: { id: 'T', title: 't', ts: 1 },
  qaPerItem: true,
  stall: 0,
  parked: [],
  items: [
    { id: 'R.1', text: 'work', kind: 'step', status: 'doing', stage: 'Development · Feat' },
    {
      id: 'L.1',
      text: 'Pull the lab into wf | when unlocked, split it in this order: Spike ...',
      kind: 'extra',
      status: 'todo',
      locked: true,
      lane: 'Later',
      stage: 'Later',
    },
    {
      id: 'L.c1.design',
      text: 'Design: Cluster',
      kind: 'extra',
      status: 'todo',
      locked: true,
      lane: 'Design',
      stage: 'Later',
    },
  ],
});
const skipWork = (s: S): S =>
  reduce(s as never, { type: 'skip', ts: 9, item: 'R.1', reason: 'not needed' } as never) as S;
const get = (s: S, id: string) => s.items.find((i) => i.id === id);

describe('Later releases and splits itself when everything else is closed (R.257)', () => {
  it('stays locked while other work is open', () => {
    const s = base();
    expect(isLockedNow(s.items as never, s.items[1] as never)).toBe(true);
  });
  it('a whole bud becomes its Design step + Spike(optional)/Risk/Plan with Design QA; Later empties', () => {
    const out = skipWork(base());
    const ids = out.items.map((i) => i.id);
    expect(ids).toEqual(
      expect.arrayContaining(['L.1', 'L.1.spike', 'L.1.risk', 'L.1.plan', 'dq.L.1']),
    );
    const bud = get(out, 'L.1');
    expect(bud?.locked).toBeUndefined();
    expect(bud?.text?.startsWith('Design: Pull the lab into wf')).toBe(true);
    expect(bud?.stage).toBe('Design');
    // no Build before its design is approved: it would hold every Design back
    expect(
      out.items.some((i) => /^Development/.test(i.stage ?? '') && i.id.startsWith('L.1')),
    ).toBe(false);
    expect(bud?.kind).toBe('step');
    expect(get(out, 'L.1.spike')?.optional).toBe(true);
    expect(get(out, 'L.c1.design')?.stage).toBe('Design');
    expect(out.items.some((i) => i.locked)).toBe(false);
    expect(out.items.some((i) => i.stage === 'Later')).toBe(false);
  });
  it('is idempotent: a later event never splits it again', () => {
    const once = skipWork(base());
    const twice = reduce(
      once as never,
      { type: 'note', ts: 10, item: 'L.1', text: 'n' } as never,
    ) as S;
    expect(twice.items.length).toBe(once.items.length);
  });
  it('a skipped locked probe does not keep Later on screen once nothing waits', () => {
    const s = base();
    s.items.push({ id: 'L.t1', text: 'probe', kind: 'extra', status: 'skipped', locked: true });
    const out = skipWork(s);
    expect(out.items.some((i) => i.locked)).toBe(false);
  });
});

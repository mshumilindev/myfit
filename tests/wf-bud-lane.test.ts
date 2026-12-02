/** Owner 29.11: buds live in one "Later" category on top; every square carries its real category (lane); when the bud
 *  unlocks the items move into those categories, their Design QA / Development QA appear, and Later vanishes. */
import { describe, expect, it } from 'vitest';
import { reduce } from '../devflow/core/wf-core.mjs';

const ev = (e: object) => e as never;
type S = {
  items: {
    id: string;
    stage?: string;
    locked?: boolean;
    lane?: string;
    qaOf?: string;
    status: string;
  }[];
};
const base = () =>
  reduce(
    reduce({ items: [], stall: 0, parked: [] } as never, ev({ type: 'start', ts: 1, task: 'T' })),
    ev({ type: 'qapolicy', ts: 2, since: 0 }),
  ) as unknown as S;
const get = (s: unknown, id: string) => (s as S).items.find((i) => i.id === id);

describe('bud lanes', () => {
  it('a locked bud with a lane sits in Later and has no QA items yet', () => {
    let s: unknown = reduce(
      base() as never,
      ev({ type: 'add', ts: 3, item: 'W', kind: 'step', text: 'work' }),
    );
    s = reduce(
      s as never,
      ev({
        type: 'add',
        ts: 4,
        item: 'L.1',
        kind: 'extra',
        text: 'design x',
        locked: true,
        ownerWord: 'bud',
        lane: 'Design',
      }),
    );
    expect(get(s, 'L.1')?.stage).toBe('Later');
    expect(get(s, 'L.1')?.lane).toBe('Design');
    expect((s as S).items.some((i) => i.qaOf === 'L.1')).toBe(false);
  });

  it('when everything else is closed the bud moves into its lane, gets its QA, and Later is gone', () => {
    let s: unknown = reduce(
      base() as never,
      ev({ type: 'add', ts: 3, item: 'W', kind: 'step', text: 'work' }),
    );
    s = reduce(
      s as never,
      ev({
        type: 'add',
        ts: 4,
        item: 'L.1',
        kind: 'extra',
        text: 'design x',
        locked: true,
        ownerWord: 'bud',
        lane: 'Design',
      }),
    );
    s = reduce(
      s as never,
      ev({
        type: 'add',
        ts: 5,
        item: 'L.2',
        kind: 'extra',
        text: 'build x',
        locked: true,
        ownerWord: 'bud',
        lane: 'Development · X',
      }),
    );
    s = reduce(
      s as never,
      ev({
        type: 'skip',
        ts: 6,
        item: 'qa.W',
        reason: 'x',
        force: true,
        ownerWord: 'owner said so',
      }),
    );
    s = reduce(s as never, ev({ type: 'skip', ts: 7, item: 'W', reason: 'x' }));
    expect(get(s, 'L.1')?.stage).toBe('Design');
    expect(get(s, 'L.2')?.stage).toBe('Development · X');
    expect(get(s, 'L.1')?.locked).toBeUndefined();
    expect((s as S).items.some((i) => i.stage === 'Later')).toBe(false);
    expect((s as S).items.some((i) => i.qaOf === 'L.1')).toBe(true);
    expect((s as S).items.some((i) => i.qaOf === 'L.2')).toBe(true);
  });

  it('wf unlock moves a legacy "Development · Later" item into Development', () => {
    // other work is open, so the bud waits until the owner's explicit unlock (an automatic release would split it, R.257)
    let s: unknown = reduce(
      base() as never,
      ev({ type: 'add', ts: 2.5, item: 'W', kind: 'step', text: 'work' }),
    );
    s = reduce(
      s as never,
      ev({
        type: 'add',
        ts: 3,
        item: 'L.9',
        kind: 'extra',
        text: 'old',
        locked: true,
        ownerWord: 'bud',
        stage: 'Development · Later',
      }),
    );
    s = reduce(s as never, ev({ type: 'unlock', ts: 4, item: 'L.9', ownerWord: 'open it now' }));
    // owner 29.11 (R.160): plain "Development" does not exist, an unlocked item lands in a feature
    expect(get(s, 'L.9')?.stage).toMatch(/^Development · /);
  });
});

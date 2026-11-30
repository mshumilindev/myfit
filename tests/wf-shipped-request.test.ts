/* eslint-disable @typescript-eslint/no-explicit-any -- untyped ESM wf events */
/** Owner 30.11: an owner request whose work already shipped is closed by its commit proof, even during an approval stop. */
import { describe, expect, it } from 'vitest';
import { emptyState, reduce, isShippedOwnerRequest } from '../devflow/core/wf-core.mjs';

const T = 1_700_000_000_000;
const base = () => {
  let s: any = emptyState();
  s = reduce(s, { type: 'start', ts: T, task: 'T1', title: 't' });
  s = reduce(s, { type: 'add', ts: T, item: 'd1', kind: 'step', text: 'design', stage: 'Design' });
  s = reduce(s, {
    type: 'add',
    ts: T,
    item: 'R.5',
    kind: 'extra',
    text: 'Design: owner request already shipped',
    stage: 'Design',
  });
  s = reduce(s, { type: 'doing', ts: T, item: 'd1', force: true, ownerWord: 'owner order test' });
  return reduce(s, { type: 'done', ts: T, item: 'd1', evidence: 'canvas board drawn' });
};

describe('shipped owner request bookkeeping', () => {
  it('recognises R.n with a commit hash in the proof, nothing else', () => {
    expect(
      isShippedOwnerRequest({ id: 'R.5' }, { type: 'done', evidence: 'commit 931302b1' }),
    ).toBe(true);
    expect(isShippedOwnerRequest({ id: 'R.5' }, { type: 'done', evidence: 'looks fine' })).toBe(
      false,
    );
    expect(
      isShippedOwnerRequest({ id: 'L.5' }, { type: 'done', evidence: 'commit 931302b1' }),
    ).toBe(false);
    expect(
      isShippedOwnerRequest({ id: 'R.5' }, { type: 'doing', evidence: 'commit 931302b1' }),
    ).toBe(false);
  });
  it('closes during an approval stop with a commit proof, refuses without one', () => {
    const s = base();
    expect(() =>
      reduce(s, { type: 'done', ts: T, item: 'R.5', evidence: 'done, trust me' }),
    ).toThrow(/approval/);
    const n = reduce(s, {
      type: 'done',
      ts: T,
      item: 'R.5',
      evidence: 'shipped in commit 931302b1',
    });
    expect(n.items.find((i: any) => i.id === 'R.5').status).toBe('done');
  });
});

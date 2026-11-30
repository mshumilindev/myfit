/* eslint-disable @typescript-eslint/no-explicit-any -- untyped ESM wf events */
/** Owner 30.11: approving a design ALWAYS seeds Development, Design QA and Development QA, mechanically. */
import { describe, expect, it } from 'vitest';
import { emptyState, reduce } from '../devflow/core/wf-core.mjs';

const T = 1_700_000_000_000;
const approved = () => {
  let s: any = emptyState();
  s = reduce(s, { type: 'start', ts: T, task: 'T1', title: 't' });
  s = reduce(s, {
    type: 'add',
    ts: T,
    item: 'L.9',
    kind: 'step',
    text: 'Design: mode toggle',
    stage: 'Design',
  });
  s = reduce(s, { type: 'needapproval', ts: T, item: 'L.9', reason: 'show the owner' });
  return reduce(s, { type: 'approve', ts: T, item: 'L.9', ownerWord: 'approved by owner' });
};

describe('approving a design seeds its whole feature chain', () => {
  it('creates Development, Design QA and Development QA in the same event', () => {
    const s = approved();
    const ids = s.items.map((i: any) => i.id);
    expect(ids).toEqual(expect.arrayContaining(['L.9.dev', 'dq.L.9', 'qa.L.9.dev']));
    const dev = s.items.find((i: any) => i.id === 'L.9.dev');
    expect(dev.stage).toBe('Development · Approved designs');
    expect(dev.designOf).toBe('L.9');
    expect(s.items.find((i: any) => i.id === 'dq.L.9').qaKind).toBe('design');
    expect(s.items.find((i: any) => i.id === 'qa.L.9.dev').qaOf).toBe('L.9.dev');
  });
  it('is not duplicated when the chain already exists', () => {
    const s = approved();
    expect(s.items.filter((i: any) => i.designOf === 'L.9')).toHaveLength(1);
    expect(s.items.filter((i: any) => i.qaOf === 'L.9')).toHaveLength(1);
  });
});

describe('amendments (owner 30.11: a design comment is not a new dev/QA task)', () => {
  it('an item added with amends gets no QA of its own and stays in the base stage', () => {
    let s: any = approved();
    const base = s.items.find((i: any) => i.id === 'L.9.dev');
    expect(base.stage).toBe('Development · Approved designs');
    s = reduce(s, {
      type: 'add',
      ts: T,
      item: 'L.9.a',
      kind: 'step',
      text: 'tweak toggle',
      amends: 'L.9.dev',
    });
    const a = s.items.find((i: any) => i.id === 'L.9.a');
    expect(a.amends).toBe('L.9.dev');
    expect(a.stage).toBe(base.stage);
    expect(s.items.some((i: any) => i.qaOf === 'L.9.a')).toBe(false);
  });
});

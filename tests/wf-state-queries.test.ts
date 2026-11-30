/* eslint-disable @typescript-eslint/no-explicit-any -- untyped ESM wf state */
import { describe, expect, it } from 'vitest';
import {
  approvalBlocking,
  approvalPending,
  isQaItem,
  isValidState,
  qaHoldingLine,
  qaOpenFor,
  queueRunOrder,
} from '../devflow/core/wf-core.mjs';

const it_ = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  text: id,
  kind: 'step',
  status: 'todo',
  ...extra,
});

describe('queueRunOrder: owner items by category rank, then by arrival', () => {
  it('sorts Design before Tests and keeps arrival order inside a category; ignores non-owner and non-todo', () => {
    const state: any = {
      items: [
        it_('t1', { from: 'owner', stage: 'Tests' }),
        it_('d1', { from: 'owner', stage: 'Design' }),
        it_('t2', { from: 'owner', stage: 'Tests' }),
        it_('x', { stage: 'Design' }),
        it_('done', { from: 'owner', stage: 'Design', status: 'done' }),
        it_('u', { from: 'owner' }),
      ],
    };
    expect(queueRunOrder(state).map((i: any) => i.id)).toEqual(['d1', 'u', 't1', 't2']);
  });
  it('an unknown category ranks as Development', () => {
    const state: any = {
      items: [
        it_('a', { from: 'owner', stage: 'Tests' }),
        it_('b', { from: 'owner', stage: 'Weird' }),
        it_('c', { from: 'owner', stage: 'Spike' }),
      ],
    };
    expect(queueRunOrder(state).map((i: any) => i.id)).toEqual(['c', 'b', 'a']);
  });
});

describe('isValidState', () => {
  const ok = (): any => ({ task: { id: 'T' }, items: [it_('a')], stall: 0, parked: [] });
  it('accepts a well formed state', () => {
    expect(isValidState(ok())).toBe(true);
    expect(isValidState({ ...ok(), task: null })).toBe(true);
    expect(isValidState({ items: [], task: null })).toBe(true);
  });
  it('rejects every malformed shape', () => {
    expect(isValidState(null)).toBe(false);
    expect(isValidState('x')).toBe(false);
    expect(isValidState({ task: null })).toBe(false);
    expect(isValidState({ ...ok(), items: 'no' })).toBe(false);
    expect(isValidState({ ...ok(), task: { id: 'bad id!' } })).toBe(false);
    expect(isValidState({ ...ok(), task: undefined })).toBe(false);
    expect(isValidState({ ...ok(), stall: -1 })).toBe(false);
    expect(isValidState({ ...ok(), stall: 1.5 })).toBe(false);
    expect(isValidState({ ...ok(), items: [it_('a'), it_('a')] })).toBe(false);
    expect(isValidState({ ...ok(), parked: 'x' })).toBe(false);
    expect(isValidState({ ...ok(), parked: [{ task: { id: 'bad id!' }, items: [] }] })).toBe(false);
    expect(isValidState({ ...ok(), parked: [{ task: { id: 'P' }, items: 'x' }] })).toBe(false);
    expect(isValidState({ ...ok(), parked: [null] })).toBe(false);
    expect(isValidState({ ...ok(), parked: [{ task: { id: 'P' }, items: [] }] })).toBe(true);
  });
});

describe('approval gate', () => {
  const state: any = {
    items: [
      it_('d', { status: 'done', needsApproval: { at: 1 } }),
      it_('gone', { status: 'skipped', needsApproval: { at: 1 } }),
      it_('x'),
      it_('qa.d', { qaOf: 'd' }),
      it_('qa.x', { qaOf: 'x' }),
    ],
  };
  it('a skipped item no longer waits for approval', () => {
    expect(approvalPending(state).map((i: any) => i.id)).toEqual(['d']);
  });
  it('one pending approval stops everything except itself and its own QA', () => {
    expect(approvalBlocking(state, state.items[0])).toBeNull();
    expect(approvalBlocking(state, state.items[3])).toBeNull();
    expect(approvalBlocking(state, state.items[2])?.id).toBe('d');
    expect(approvalBlocking(state, state.items[4])?.id).toBe('d');
  });
  it('no pending approval blocks nothing', () => {
    expect(approvalBlocking({ items: [it_('x')] } as any, it_('x'))).toBeNull();
  });
});

describe('QA that holds the line', () => {
  const base = (qa: Record<string, unknown>, dev: Record<string, unknown> = {}): any => ({
    items: [it_('a', { status: 'done', ...dev }), it_('qa.a', { qaOf: 'a', ...qa })],
  });
  it('isQaItem is true only for items with a string qaOf', () => {
    expect(isQaItem({ qaOf: 'a' })).toBe(true);
    expect(isQaItem({ qaOf: 5 })).toBe(false);
    expect(isQaItem({})).toBe(false);
  });
  it('qaOpenFor: todo or doing QA of a finished item; never design QA, never done QA', () => {
    expect(qaOpenFor(base({})).map((q: any) => q.id)).toEqual(['qa.a']);
    expect(qaOpenFor(base({ status: 'doing' }))).toHaveLength(1);
    expect(qaOpenFor(base({ status: 'done' }))).toHaveLength(0);
    expect(qaOpenFor(base({ status: 'blocked' }))).toHaveLength(0);
    expect(qaOpenFor(base({ qaKind: 'design' }))).toHaveLength(0);
    expect(qaOpenFor(base({}, { status: 'todo' }))).toHaveLength(0);
    expect(qaOpenFor(base({ armed: true }, { status: 'todo' }))).toHaveLength(1);
  });
  it('a development item reopened for cpd still holds its QA line', () => {
    expect(qaOpenFor(base({}, { status: 'blocked', needs: 'cpd' }))).toHaveLength(1);
    expect(qaOpenFor(base({}, { status: 'blocked', needs: 'access' }))).toHaveLength(0);
  });
  it('qaHoldingLine also holds blocked QA, except one that only waits for cpd or a deploy', () => {
    expect(qaHoldingLine(base({ status: 'blocked', needs: 'access', reason: 'x' }))).toHaveLength(
      1,
    );
    expect(
      qaHoldingLine(base({ status: 'blocked', needs: 'cpd', reason: 'waits for cpd' })),
    ).toHaveLength(0);
    expect(
      qaHoldingLine(base({ status: 'blocked', needs: 'cpd', reason: 'other thing' })),
    ).toHaveLength(1);
    expect(qaHoldingLine(base({ status: 'done' }))).toHaveLength(0);
    expect(qaHoldingLine(base({ qaKind: 'design' }))).toHaveLength(0);
  });
  it('a pending approval of the QA owner item lets its QA through the approval check', () => {
    const s = base({}, { needsApproval: { at: 1 } });
    expect(qaHoldingLine(s).map((q: any) => q.id)).toEqual(['qa.a']);
  });
});

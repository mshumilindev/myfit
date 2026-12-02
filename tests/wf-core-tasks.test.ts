import { describe, expect, it } from 'vitest';
import { emptyState, featureOf, reduce } from '../devflow/core/wf-core.mjs';

// Mutation-killing contracts for the task events and feature lookup of the reducer (Stryker shard 451-900 fell under 65 %).
const start = (task = 'A', extra = {}) => ({
  type: 'start',
  task,
  title: `title ${task}`,
  ts: 1,
  ...extra,
});
const force = { force: true, ownerWord: 'owner said so' };

describe('start / also / switch keep every task', () => {
  it('start sets title, optional summary and an empty parked list', () => {
    const s = reduce(emptyState(), start('A', { summary: 'what it is' }));
    expect(s.task).toMatchObject({ id: 'A', title: 'title A', summary: 'what it is', ts: 1 });
    expect(s.parked).toEqual([]);
    expect(s.items).toEqual([]);
    const bare = reduce(emptyState(), { type: 'start', task: 'B', ts: 2 });
    expect(bare.task.title).toBe('');
    expect('summary' in bare.task).toBe(false);
  });
  it('start keeps already parked tasks', () => {
    const s0 = { ...reduce(emptyState(), start('A')), parked: [{ task: { id: 'P' }, items: [] }] };
    expect(reduce(s0, start('B')).parked).toHaveLength(1);
  });
  it('also parks the current task with its flags and refuses a duplicate id', () => {
    const s0 = { ...reduce(emptyState(), start('A')), qaPerItem: true, questions: [{ id: 'q' }] };
    const s1 = reduce(s0, { type: 'also', task: 'B', title: 'b', summary: 'sum', ts: 2, ...force });
    expect(s1.task).toMatchObject({ id: 'B', title: 'b', summary: 'sum' });
    expect(s1.parked).toHaveLength(1);
    expect(s1.parked[0]).toMatchObject({
      task: { id: 'A' },
      qaPerItem: true,
      questions: [{ id: 'q' }],
    });
    expect(() => reduce(s1, { type: 'also', task: 'A', ts: 3, ...force })).toThrow(
      /task exists: A/,
    );
    expect(() => reduce(s0, { type: 'also', task: 'A', ts: 3, ...force })).toThrow(
      /task exists: A/,
    );
    const s2 = reduce(reduce(emptyState(), start('X')), {
      type: 'also',
      task: 'Y',
      ts: 2,
      ...force,
    });
    expect('qaPerItem' in s2.parked[0]).toBe(false);
    expect('questions' in s2.parked[0]).toBe(false);
    expect(s2.task.title).toBe('');
  });
  it('switch returns the parked task with its flags and parks the current one', () => {
    let s = { ...reduce(emptyState(), start('A')), qaPerItem: true, questions: [{ id: 'q' }] };
    s = reduce(s, { type: 'also', task: 'B', ts: 2, ...force });
    s = {
      ...s,
      parked: s.parked.map((p: object) => ({ ...p, qaPerItem: true, questions: [{ id: 'z' }] })),
      stall: 4,
    };
    const back = reduce(s, { type: 'switch', task: 'A', ts: 3, ...force });
    expect(back.task.id).toBe('A');
    expect(back.qaPerItem).toBe(true);
    expect(back.questions).toEqual([{ id: 'z' }]);
    expect(back.parked).toHaveLength(1);
    expect(back.parked[0]).toMatchObject({ task: { id: 'B' }, stall: 4 });
    expect(() => reduce(back, { type: 'switch', task: 'nope', ts: 4, ...force })).toThrow(
      /no parked task: nope/,
    );
    const plain = reduce(reduce(emptyState(), start('A')), {
      type: 'also',
      task: 'B',
      ts: 2,
      ...force,
    });
    const p2 = reduce(plain, { type: 'switch', task: 'A', ts: 3, ...force });
    expect('qaPerItem' in p2).toBe(false);
    expect('questions' in p2).toBe(false);
    expect(p2.stall).toBe(0);
  });
});

describe('chat and summary address the active or a parked task', () => {
  const two = () =>
    reduce(reduce(emptyState(), start('A')), { type: 'also', task: 'B', ts: 2, ...force });
  it('chat on the active task, on a parked one, and an unknown task', () => {
    const s = two();
    expect(
      reduce(s, { type: 'chat', text: ' https://claude.ai/chat/id1xxxxxxx ', ts: 3 }).task.chat,
    ).toBe('https://claude.ai/chat/id1xxxxxxx');
    expect(
      reduce(s, { type: 'chat', task: 'B', text: 'https://claude.ai/chat/id2xxxxxxx', ts: 3 }).task
        .chat,
    ).toBe('https://claude.ai/chat/id2xxxxxxx');
    const p = reduce(s, {
      type: 'chat',
      task: 'A',
      text: 'https://claude.ai/chat/id3xxxxxxx',
      ts: 3,
    });
    expect(p.parked[0].task.chat).toBe('https://claude.ai/chat/id3xxxxxxx');
    expect(p.task.chat).toBeUndefined();
    expect(() =>
      reduce(s, { type: 'chat', task: 'zz', text: 'https://claude.ai/chat/iduxxxxxxx', ts: 3 }),
    ).toThrow(/no task: zz/);
    expect(() =>
      reduce(emptyState(), { type: 'chat', text: 'https://claude.ai/chat/iduxxxxxxx', ts: 3 }),
    ).toThrow(/no active task/);
    const other = reduce(
      reduce(s, { type: 'chat', task: 'A', text: 'https://claude.ai/chat/idxxxxxxxx', ts: 3 }),
      {
        type: 'chat',
        task: 'A',
        text: 'https://claude.ai/chat/idyxxxxxxx',
        ts: 4,
      },
    );
    expect(other.parked).toHaveLength(1);
  });
  it('summary on the active task, on a parked one, and an unknown task', () => {
    const s = two();
    expect(reduce(s, { type: 'summary', text: 'S1', ts: 3 }).task.summary).toBe('S1');
    expect(reduce(s, { type: 'summary', task: 'B', text: 'S2', ts: 3 }).task.summary).toBe('S2');
    const p = reduce(s, { type: 'summary', task: 'A', text: 'S3', ts: 3 });
    expect(p.parked[0].task.summary).toBe('S3');
    expect(p.task.summary).toBeUndefined();
    expect(() => reduce(s, { type: 'summary', task: 'zz', text: 'u', ts: 3 })).toThrow(
      /no task: zz/,
    );
    expect(() => reduce(emptyState(), { type: 'summary', text: 'u', ts: 3 })).toThrow(
      /no active task/,
    );
  });
});

describe('featureOf', () => {
  const state = {
    items: [
      { id: 'D.1', status: 'done', stage: 'Development · Alpha' },
      { id: 'qa.D.1', status: 'todo', qaOf: 'D.1', stage: 'Development QA' },
      { id: 'qa.X', status: 'todo', qaOf: 'missing', stage: 'Development QA' },
    ],
  };
  it('explicit feature, stage name, QA subject, none', () => {
    expect(featureOf(state, { id: 'x', feature: 'Beta' })).toBe('Beta');
    expect(featureOf(state, { id: 'x', feature: '', stage: 'Development · Gamma' })).toBe('Gamma');
    expect(featureOf(state, { id: 'x', feature: 5, stage: 'Development · Gamma' })).toBe('Gamma');
    expect(featureOf(state, state.items[0])).toBe('Alpha');
    expect(featureOf(state, state.items[1])).toBe('Alpha');
    expect(featureOf(state, state.items[2])).toBeNull();
    expect(featureOf(state, { id: 'x', stage: 'Development' })).toBeNull();
    expect(featureOf(state, { id: 'x', stage: 'Tests' })).toBeNull();
  });
});

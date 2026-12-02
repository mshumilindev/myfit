import { describe, expect, it } from 'vitest';
import { nextStepOf, needsCpdProof } from '../devflow/bin/wf-snapshot.mjs';

const items = [
  { id: 'gate.5', text: 'Client tests', status: 'done', stage: 'Quality gate' },
  { id: 'gate.7', text: 'Patch coverage', status: 'done', stage: 'Quality gate' },
  { id: 'gate.1', text: 'eslint', status: 'done', stage: 'Quality gate' },
];

describe('CI-only gates outdated by new local commits (R.256)', () => {
  it('are re-proved only by cpd: never offered as the next step or in "all at once"', () => {
    const stale = new Set(['gate.5', 'gate.7']);
    expect(needsCpdProof(items[0], stale)).toBe(true);
    expect(needsCpdProof(items[2], new Set(['gate.1']))).toBe(false); // locally provable
    const n: { kind: string; promptAll?: string } = nextStepOf('T', items, stale, items[0]);
    expect(n.kind).toBe('cpd');
  });
  it('a locally provable outdated gate stays plain work', () => {
    const n: { kind: string } = nextStepOf('T', items, new Set(['gate.1']), items[2]);
    expect(n.kind).toBe('work');
  });
});

describe('a running recheck is in progress, never "next step" (R.256)', () => {
  it('replaces the next card with a doing card naming the steps being re-proved', async () => {
    const { markRechecking } = await import('../devflow/bin/wf-snapshot.mjs');
    const tasks = [
      {
        blocks: [{ id: 'tests.1' }, { id: 'gate.4' }],
        next: { kind: 'work', stage: 'Tests', id: 'tests.1', label: 'x', prompt: 'p' },
      },
    ];
    const raw = JSON.stringify({ pid: 0, at: 1000, ids: ['tests.1', 'gate.4'] });
    markRechecking(tasks as never, raw, 2000);
    expect(tasks[0].next.kind).toBe('doing');
    expect(tasks[0].next.label).toContain('Re-checking 2 steps: tests.1, gate.4');
  });
});

describe('markers touch only the right card (R.260, verifier findings)', () => {
  it('a verifier marker turns a work card into "Verifier running", never a cpd card', async () => {
    const { markVerifying } = await import('../devflow/bin/wf-snapshot.mjs');
    const mk = (kind: string) => [
      {
        task: 'T',
        blocks: [{ id: 'qa.R.1', status: 'todo' }],
        next: { kind, stage: 'Development QA', id: 'qa.R.1', label: 'x', prompt: 'p' },
      },
    ];
    const raw = JSON.stringify({ at: 1000, ids: ['qa.R.1'] });
    const work = mk('work');
    markVerifying(work as never, raw, 2000);
    expect(work[0].next.kind).toBe('doing');
    expect(work[0].next.label).toBe('Verifier running: qa.R.1');
    const cpd = mk('cpd');
    markVerifying(cpd as never, raw, 2000);
    expect(cpd[0].next.kind).toBe('cpd');
    const old = mk('work');
    markVerifying(old as never, JSON.stringify({ at: 1, ids: ['qa.R.1'] }), 31 * 60000);
    expect(old[0].next.kind).toBe('work');
  });
  it('a recheck marker of another task does not animate this one', async () => {
    const { markRechecking } = await import('../devflow/bin/wf-snapshot.mjs');
    const tasks = [
      {
        task: 'B',
        blocks: [{ id: 'tests.1' }],
        next: { kind: 'work', stage: 'Tests', id: 'tests.1' },
      },
    ];
    markRechecking(
      tasks as never,
      JSON.stringify({ pid: 0, at: 1000, ids: ['tests.1'], task: 'A' }),
      2000,
    );
    expect(tasks[0].next.kind).toBe('work');
  });
});

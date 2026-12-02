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

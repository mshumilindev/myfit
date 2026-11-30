import { describe, expect, it } from 'vitest';
import { nextStepOf } from '../devflow/bin/wf-snapshot.mjs';

const gate = (id: string, status = 'todo') => ({
  id,
  text: `Quality gate: ${id}`,
  status,
  kind: 'step',
  cat: 'Quality gate',
});

describe('Quality gate: one prompt for all open gate steps', () => {
  it('offers promptAll naming every open gate when several are open', () => {
    const items = [gate('gate.1'), gate('gate.2'), gate('gate.3', 'done')];
    const n = nextStepOf('T-1', items, new Set(), items[0]);
    expect(n.promptAll).toContain('[wfp:gates:T-1]');
    expect(n.promptAll).toContain('gate.1, gate.2');
    expect(n.promptAll).not.toContain('gate.3');
    expect(n.labelAll).toBe('Run all 2 gate steps');
  });
  it('offers nothing for a single open gate', () => {
    const items = [gate('gate.1'), gate('gate.3', 'done')];
    expect(nextStepOf('T-1', items, new Set(), items[0]).promptAll).toBeUndefined();
  });
});

import { describe, expect, it } from 'vitest';
import { summarize } from '../devflow/bin/wf-snapshot.mjs';
import { progress } from '../devflow/core/wf-core.mjs';

const item = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  text: id,
  status,
  kind: 'step',
  cat: 'Development',
  ...extra,
});

describe('widget snapshot counts the same done items as wf status', () => {
  it('a step blocked on cpd is not subtracted from the done count a second time', () => {
    const items = [
      item('a', 'done', { evidence: 'x' }),
      item('b', 'done', { evidence: 'x' }),
      item('c', 'blocked', { needs: 'cpd', reason: 'waits for cpd' }),
      item('d', 'todo'),
    ];
    const snap = summarize('T-1', items, true, null, Date.now(), []);
    expect(snap.done).toBe(2);
    expect(snap.done).toBe(progress({ items, events: [] }).done);
  });
});

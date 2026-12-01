import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs
import { budText } from '../devflow/bin/wf.mjs';

describe('a bud request becomes one Later item with split guidance (R.229)', () => {
  it('carries the title and the recipe, in English', () => {
    const t = budText('Widget on the fly');
    expect(t.startsWith('Widget on the fly | when unlocked, split it')).toBe(true);
    for (const w of [
      'Spike',
      'Design',
      'Risk',
      'Plan',
      'Build',
      'Development QA',
      'Tests',
      'Quality gate',
    ])
      expect(t).toContain(w);
    expect(t).toContain('Do not pre-split earlier');
  });
});

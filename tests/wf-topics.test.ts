import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM helper
import { topicNames, topicRoot } from '../devflow/core/wf-topics.mjs';

/** Owner 29.11: cluster names are always informative, never a bare id root such as R, V or D. */
describe('cluster topic names', () => {
  it('names known roots and falls back to the first item words, never a bare letter', () => {
    const items = [
      { id: 'R.1', text: 'Owner asks' },
      { id: 'qa.R.1', text: 'QA of it' },
      { id: 'V.4', text: 'Remove the installer' },
      { id: 'ZZ.1', text: 'WF-Z Brand new topic about widgets and more words' },
      { id: 'dq.Q9.2', text: '' },
    ];
    const n = topicNames(items) as Map<string, string>;
    expect(n.get('R')).toBe('Owner requests');
    expect(n.get('ZZ')).toMatch(/^Brand new topic/);
    expect(n.get('Q9')).toBe('Topic Q9');
    for (const name of n.values()) expect(name).not.toMatch(/^[A-Z]{1,3}$/);
  });
  it('maps qa. and dq. ids to the root of the item they check', () => {
    expect(topicRoot('qa.R.113')).toBe('R');
    expect(topicRoot('dq.K.d')).toBe('K');
  });
});

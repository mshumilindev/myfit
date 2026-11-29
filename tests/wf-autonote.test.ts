/* eslint-disable @typescript-eslint/no-explicit-any -- untyped ESM wf state */
import { describe, expect, it } from 'vitest';
import { reduce } from '../devflow/core/wf-core.mjs';
import { autoNoteText } from '../devflow/bin/wf-watchdog.mjs';

const doing = (extra: object = {}) => ({
  task: { id: 'T', title: 't', ts: 1 },
  items: [{ id: 'a', text: 'a', kind: 'step', status: 'doing', stage: 'Development', ...extra }],
  stall: 0,
  parked: [],
});
const journal = [JSON.stringify({ type: 'done', ts: 1_700_000_000_000, item: 'x' })];

describe('automatic live note', () => {
  it('stays silent while the chat note is fresh', () => {
    const s: any = doing({ note: 'mine', noteAt: 1_700_000_100_000 });
    expect(autoNoteText(s, journal, 1_700_000_100_000 + 30_000)).toBeNull();
  });
  it('fills a stale note from the journal, keeps the chat text and does not touch noteAt or pct', () => {
    let s: any = doing({ note: 'mine', noteAt: 1, pct: 40 });
    const live = autoNoteText(s, journal, 1_700_000_300_000) as any;
    expect(live.text).toMatch(/^auto: last wf activity done x at .* UTC · mine$/);
    s = reduce(s, { type: 'note', ts: 5, item: 'a', text: live.text, auto: true } as never);
    expect(s.items[0]).toMatchObject({ noteAt: 1, pct: 40, autoNote: true });
    expect(autoNoteText(s, journal, 1_700_000_400_000)).toBeNull();
  });
  it('a manual note clears the automatic flag', () => {
    let s: any = doing({ note: 'x', autoNote: true, noteAt: 1 });
    s = reduce(s, { type: 'note', ts: 9, item: 'a', text: 'fresh' } as never);
    expect(s.items[0].autoNote).toBeUndefined();
    expect(s.items[0].noteAt).toBe(9);
  });
});

import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs without types
import { labelOf, queuedMessages, worthAdding } from '../devflow/core/wf-intake.mjs';

const line = (ts: string, text: string, kind = 'human') =>
  JSON.stringify({
    attachment: {
      type: 'queued_command',
      origin: { kind },
      timestamp: ts,
      prompt: [
        { type: 'text', text: '<system-reminder>time zone</system-reminder>' },
        { type: 'text', text },
      ],
    },
  });

describe('mid-turn owner messages', () => {
  const t = [
    line('2026-11-28T17:00:00Z', 'old message that must not be replayed'),
    line('2026-11-28T17:30:00Z', 'redesign is a new subtask, add it'),
    line('2026-11-28T17:31:00Z', 'tool output not from a human', 'system'),
    '{"type":"user"}',
    'not json queued_command',
    line('2026-11-28T17:32:00Z', 'ok'),
  ].join('\n');

  it('returns only human messages newer than the cursor, without system reminders', () => {
    const got = queuedMessages(t, '2026-11-28T17:10:00Z');
    expect(got.map((m: { text: string }) => m.text)).toEqual([
      'redesign is a new subtask, add it',
      'ok',
    ]);
  });
  it('skips short acknowledgements and labels long ones', () => {
    expect(worthAdding('ok')).toBe(false);
    // owner rule 29.11: only messages that ask for something become items
    expect(worthAdding('в канвасі')).toBe(false);
    expect(worthAdding('додай це в канвас')).toBe(true);
    expect(worthAdding('здаWIDGET-START-TEST-3: delivery check only')).toBe(false);
    expect(worthAdding('але ти ж вже їх запустив')).toBe(true);
    expect(worthAdding('cpd')).toBe(false);
    expect(worthAdding('redesign is a new subtask, add it')).toBe(true);
    expect(labelOf('x'.repeat(200)).length).toBe('Owner request: '.length + 90);
  });
});

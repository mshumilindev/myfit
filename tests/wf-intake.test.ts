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

describe('copied widget prompts are never new requests (owner 30.11, R.213)', () => {
  it('recognises every prompt the widget generates and still files real requests', async () => {
    const { isWidgetPrompt, widgetPromptStep, worthAdding } =
      await import('../devflow/core/wf-intake.mjs');
    const next =
      'SPO-639: do the next step now. Stage Quality gate, step gate.5: Client tests (8 shards) with threshold 80. Do it, prove it with wf done gate.5 --evidence "<command|file|link>", then take the next open step. Do not stop or ask for confirmation; skip anything blocked on cpd and name it at the end.';
    expect(isWidgetPrompt(next)).toBe(true);
    expect(widgetPromptStep(next)).toBe('gate.5');
    expect(worthAdding(next)).toBe(false);
    expect(
      isWidgetPrompt(
        'SPO-639: step gate.5 (Client tests) is in progress: running. Continue it, prove it with wf done gate.5 --evidence "<command|file|link>"',
      ),
    ).toBe(true);
    expect(
      isWidgetPrompt('SPO-639: step X.1 (t) is blocked, waiting on cpd: r. Find a way around it'),
    ).toBe(true);
    expect(
      isWidgetPrompt(
        'SPO-639: every step is done. Verify each acceptance criterion with its evidence',
      ),
    ).toBe(true);
    expect(
      isWidgetPrompt(
        'SPO-639: paused and waiting for my answer: Q1 (x): y. Ask me the question here',
      ),
    ).toBe(true);
    expect(isWidgetPrompt('SPO-639 Q.1: Which board?\nMy answer: ')).toBe(true);
    expect(worthAdding('please fix the hover animation on the card')).toBe(true);
  });
});

describe('prompts the widget really generates are all recognised (owner 30.11, R.213)', () => {
  it('nextStepOf prompts for work, in-progress, blocked and finished states match isWidgetPrompt', async () => {
    const { isWidgetPrompt } = await import('../devflow/core/wf-intake.mjs');
    const { nextStepOf } = await import('../devflow/bin/wf-snapshot.mjs');
    type Step = { prompt?: string } | null;
    const mk = (items: Record<string, unknown>[]) => nextStepOf('T-1', items, new Set()) as Step;
    const todo = mk([{ id: 'D1', text: 'build it', status: 'todo', stage: 'Development' }]);
    const doing = mk([
      { id: 'D1', text: 'build it', status: 'doing', stage: 'Development', note: 'working' },
    ]);
    const blocked = mk([
      {
        id: 'D1',
        text: 'build it',
        status: 'blocked',
        stage: 'Development',
        needs: 'access',
        reason: 'no key',
      },
    ]);
    const done = mk([
      { id: 'D1', text: 'build it', status: 'done', stage: 'Development', evidence: 'x' },
    ]);
    for (const n of [todo, doing, blocked, done]) {
      if (n && n.prompt && n.prompt !== 'cpd') expect(isWidgetPrompt(n.prompt)).toBe(true);
    }
  });
});

describe('widget prompt markers survive whitespace folding and do not swallow real requests (R.213)', () => {
  it('matches single-line folded forms and rejects ordinary text that merely quotes a fragment', async () => {
    const { isWidgetPrompt } = await import('../devflow/core/wf-intake.mjs');
    expect(isWidgetPrompt('SPO-1 Q.1: Which? Options: a / b My answer:')).toBe(true);
    expect(
      isWidgetPrompt(
        'SPO-1: run the queue now. Run node scripts/wf.mjs runq (it starts the item), do it, prove it with wf done <id> --evidence "<command|file|link>"',
      ),
    ).toBe(true);
    expect(
      isWidgetPrompt(
        'SPO-1: I APPROVE D.1 (x) exactly as it is described. This message is my approval: record it',
      ),
    ).toBe(true);
    expect(
      isWidgetPrompt(
        'SPO-1: gate.4 (tests) is blocked. How. Prove it with wf done --evidence, keep wf statuses current',
      ),
    ).toBe(true);
    expect(
      isWidgetPrompt('SPO-1: re-verify D.1 (x). First run wf reverify D.1 so the step shows'),
    ).toBe(true);
    expect(isWidgetPrompt('Додай кнопку: step 3 (x) is in progress у віджеті')).toBe(false);
    expect(isWidgetPrompt('please check how the Reopen skipped items text looks')).toBe(false);
  });
});

describe('every widget prompt carries a unique [wfp:kind:id] marker (owner 30.11, R.213)', () => {
  it('the marker alone identifies a copied prompt and the step it names', async () => {
    const { wfp, isWidgetPrompt, widgetPromptStep, worthAdding } =
      await import('../devflow/core/wf-intake.mjs');
    const p = `${wfp('step', 'gate.5')}SPO-1: please do whatever you like with this`;
    expect(p.startsWith('[wfp:step:gate.5] ')).toBe(true);
    expect(isWidgetPrompt(p)).toBe(true);
    expect(widgetPromptStep(p)).toBe('gate.5');
    expect(worthAdding(p)).toBe(false);
    expect(widgetPromptStep(wfp('ask', 'Q.1') + 'x')).toBeNull();
    expect(isWidgetPrompt('text [wfp:step:gate.5] in the middle')).toBe(false);
  });
});

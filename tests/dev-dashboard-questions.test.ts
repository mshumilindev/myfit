// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/no-explicit-any -- untyped ESM snapshot */
/** Open questions on the Dev Console and in the widget snapshot. */
import { describe, expect, it, vi } from 'vitest';
import { questionsCard } from '../devflow/dashboard/ui/views.js';
import { cleanOp } from '../devflow/dashboard/server/queue-push.mjs';
import { validateSnapshot } from '../devflow/dashboard/server/collector.mjs';
import { summarize } from '../devflow/bin/wf-snapshot.mjs';

const q = (extra: object = {}) => ({
  id: 'ASK.1',
  text: 'Which theme first?',
  status: 'open',
  options: ['Solstice', 'Dune'],
  askedAt: 5,
  ...extra,
});

describe('questions card', () => {
  it('lists open questions with option chips, answer, copy and dismiss', () => {
    const el = questionsCard({ id: 'T', questions: [q()] }) as HTMLElement;
    expect(el.textContent).toContain('Open questions · 1');
    expect(el.textContent).toContain('Which theme first?');
    const labels = [...el.querySelectorAll('button')].map((b) => b.textContent);
    expect(labels).toEqual(['Solstice', 'Dune', 'Send answer', 'Copy question', 'Dismiss']);
  });

  it('an option chip posts the answer to the queue endpoint', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const el = questionsCard({ id: 'T', questions: [q()] }) as HTMLElement;
    (el.querySelectorAll('button')[1] as HTMLButtonElement).click();
    await Promise.resolve();
    const [url, init] = fetchMock.mock.calls[0] as any;
    expect(url).toBe('/api/queue');
    expect(JSON.parse(init.body)).toEqual({
      op: 'answer',
      question: 'ASK.1',
      text: 'Dune',
      task: 'T',
    });
    vi.unstubAllGlobals();
  });

  it('shows the empty line and folds answered questions into a muted list', () => {
    const empty = questionsCard({ id: 'T', questions: [] }) as HTMLElement;
    expect(empty.textContent).toContain('No open questions');
    const done = questionsCard({
      id: 'T',
      questions: [q({ status: 'answered', answer: 'Dune' })],
    }) as HTMLElement;
    expect(done.textContent).toContain('Open questions · 0');
    expect(done.textContent).toContain('1 answered this session');
    expect(done.textContent).toContain('ASK.1: “Which theme first?” → Dune');
  });
});

describe('question plumbing', () => {
  it('cleanOp accepts answer/dismiss for a question id and rejects junk', () => {
    const a: any = cleanOp({ op: 'answer', task: 'T', question: 'ASK.1', text: '  Dune  ' });
    expect(a).toMatchObject({ op: 'answer', question: 'ASK.1', text: 'Dune', via: 'dashboard' });
    expect(cleanOp({ op: 'answer', task: 'T', question: 'ASK.1', text: '' })).toBeNull();
    expect(cleanOp({ op: 'answer', task: 'T', question: 'a b', text: 'x' })).toBeNull();
    expect(cleanOp({ op: 'dismiss', task: 'T', question: 'ASK.2' })).toMatchObject({
      op: 'dismiss',
      question: 'ASK.2',
    });
    expect(
      cleanOp({ op: 'answer', task: 'T', question: 'ASK.1', text: 'x'.repeat(900) })?.text,
    ).toHaveLength(400);
  });

  it('the widget snapshot carries clipped questions; the dashboard validator allows 400 chars only there', () => {
    const t: any = summarize('T', [], true, { perHour: 0 }, 10, [], 't', 's', [
      q({ text: 'w '.repeat(300) }),
    ]);
    expect(t.questions[0].text.length).toBeLessThanOrEqual(400);
    expect(t.questions[0].options).toEqual(['Solstice', 'Dune']);
    const ok = {
      v: 1,
      tasks: [{ id: 'SPO-1', questions: [{ id: 'ASK.1', text: 'ab '.repeat(100) }] }],
    };
    expect(validateSnapshot(ok)).toEqual([]);
    const bad = { v: 1, tasks: [{ id: 'SPO-1', title: 'ab '.repeat(100) }] };
    expect(validateSnapshot(bad).join()).toContain('longer than 80');
  });
});

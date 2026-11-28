/* eslint-disable @typescript-eslint/no-explicit-any -- untyped ESM wf events */
/** Open questions: ask / answer / dismissq events, CLI commands, inbox op, status line and journal privacy. */
import { describe, expect, it } from 'vitest';
import {
  reduce,
  renderStatus,
  progress,
  toJournalEntry,
  validateEvent,
} from '../devflow/core/wf-core.mjs';
import { eventsFromInbox } from '../devflow/core/wf-inbox.mjs';
import { buildEvent, parseArgs } from '../devflow/bin/wf.mjs';

const base = (): any => ({
  task: { id: 'T', title: 't', summary: 's', ts: 1 },
  items: [{ id: 'a', text: 'a', kind: 'step', status: 'todo', stage: 'Development' }],
  stall: 0,
  parked: [],
});
const ask = (s: any, text = 'Which theme first?', extra: object = {}) =>
  reduce(s, { type: 'ask', ts: 10, text, ...extra });

describe('open questions', () => {
  it('ask creates ASK.n with cleaned text and at most four unique options', () => {
    const s = ask(base(), '  Which\n theme  first? ', {
      options: ['Solstice', 'Solstice', 'Dune', '', 'Mono', 'Neon', 'Extra'],
      item: 'a',
    });
    expect(s.questions).toHaveLength(1);
    expect(s.questions[0]).toMatchObject({
      id: 'ASK.1',
      text: 'Which theme first?',
      options: ['Solstice', 'Dune', 'Mono', 'Neon'],
      item: 'a',
      status: 'open',
      askedAt: 10,
    });
    expect(ask(s).questions.map((q: any) => q.id)).toEqual(['ASK.1', 'ASK.2']);
  });

  it('answer settles once; a repeat or a later dismiss changes nothing', () => {
    const s1 = ask(base());
    const s2 = reduce(s1, {
      type: 'answer',
      ts: 20,
      question: 'ASK.1',
      text: 'Dune',
      via: 'widget',
    });
    expect(s2.questions[0]).toMatchObject({ status: 'answered', answer: 'Dune', via: 'widget' });
    const s3 = reduce(s2, { type: 'answer', ts: 30, question: 'ASK.1', text: 'Other' });
    expect(s3.questions[0].answer).toBe('Dune');
    const s4 = reduce(s2, { type: 'dismissq', ts: 40, question: 'ASK.1' });
    expect(s4.questions[0].status).toBe('answered');
  });

  it('dismissq closes an open question; unknown ids and empty text are refused', () => {
    const s = reduce(ask(base()), { type: 'dismissq', ts: 20, question: 'ASK.1' });
    expect(s.questions[0].status).toBe('dismissed');
    expect(() => reduce(s, { type: 'answer', ts: 1, question: 'ASK.9', text: 'x' })).toThrow(
      /unknown question/,
    );
    expect(() => validateEvent({ type: 'ask', ts: 1, text: '  ' })).toThrow(/question text/);
    expect(() => validateEvent({ type: 'answer', ts: 1, question: 'ASK.1', text: '' })).toThrow(
      /needs text/,
    );
  });

  it('questions never touch progress and survive parking and switching tasks', () => {
    const s = ask(base());
    expect(progress(s)).toEqual(progress(base()));
    const parked = reduce(s, { type: 'also', ts: 5, task: 'U', title: 'u' });
    expect(parked.questions).toBeUndefined();
    const back = reduce(parked, { type: 'switch', ts: 6, task: 'T' });
    expect(back.questions).toHaveLength(1);
  });

  it('status lists open questions and drops answered ones', () => {
    const s = ask(ask(base()));
    expect(renderStatus(s)).toContain('відкриті питання (2): ASK.1 ASK.2');
    const done = reduce(s, { type: 'answer', ts: 2, question: 'ASK.1', text: 'ok' });
    expect(renderStatus(done)).toContain('відкриті питання (1): ASK.2');
  });

  it('the journal keeps the question id but never the texts', () => {
    const e = { type: 'answer', ts: 1, question: 'ASK.1', text: 'secret answer', ref: 'r1' };
    const j = toJournalEntry(e);
    expect(j).toEqual({ type: 'answer', ts: 1, question: 'ASK.1', ref: 'r1' });
    expect(
      JSON.stringify(toJournalEntry({ type: 'ask', ts: 1, text: 'private question' })),
    ).not.toContain('private');
  });

  it('CLI builds the events', () => {
    expect(
      buildEvent('ask', parseArgs(['Pick', 'one?', '--options', 'a|b', '--item', 'a']), 5),
    ).toEqual({ type: 'ask', ts: 5, text: 'Pick one?', options: ['a', 'b'], item: 'a' });
    expect(buildEvent('answer', parseArgs(['ASK.1', 'Dune', 'it', 'is']), 6)).toEqual({
      type: 'answer',
      ts: 6,
      question: 'ASK.1',
      text: 'Dune it is',
      via: 'chat',
    });
    expect(buildEvent('dismissq', parseArgs(['ASK.2']), 7)).toEqual({
      type: 'dismissq',
      ts: 7,
      question: 'ASK.2',
    });
  });

  it('inbox answers and dismisses idempotently, ignores bad or foreign files', () => {
    const s = ask(base());
    const file = (o: object) => ({
      path: 'x',
      body: JSON.stringify({ v: 1, task: 'T', ts: 50, ...o }),
    });
    const events = eventsFromInbox(
      [
        file({ id: 'w1', op: 'answer', question: 'ASK.1', text: ' Dune ' }),
        file({ id: 'w2', op: 'dismiss', question: 'ASK.1' }),
        file({ id: 'w3', op: 'answer', question: 'ASK.1', text: '' }),
        file({ id: 'w4', op: 'answer', question: 'bad id', text: 'x' }),
        {
          path: 'y',
          body: JSON.stringify({
            v: 1,
            id: 'w5',
            op: 'answer',
            task: 'OTHER',
            question: 'ASK.1',
            text: 'x',
          }),
        },
      ],
      s,
      99,
    );
    expect(events.map((e: any) => [e.type, e.ref])).toEqual([
      ['answer', 'w1'],
      ['dismissq', 'w2'],
    ]);
    expect(events[0]).toMatchObject({ question: 'ASK.1', text: 'Dune', via: 'widget' });
    let st = s;
    for (const e of events) st = reduce(st, e);
    expect(st.questions[0]).toMatchObject({ status: 'answered', answer: 'Dune', via: 'widget' });
    expect(
      eventsFromInbox([file({ id: 'w1', op: 'answer', question: 'ASK.1', text: 'Dune' })], st, 99),
    ).toEqual([]);
  });
});

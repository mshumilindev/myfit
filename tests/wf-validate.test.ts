import { describe, expect, it } from 'vitest';
import { CHAT_RE, ID_RE, KINDS, NEEDS, validateEvent } from '../devflow/core/wf-core.mjs';

const ev = (extra: Record<string, unknown>) => ({ ts: 1, ...extra });
const ITEM_TYPES = [
  'add',
  'doing',
  'done',
  'block',
  'unblock',
  'unskip',
  'need',
  'lock',
  'unlock',
  'note',
  'qacycle',
  'needapproval',
  'approve',
  'pause',
  'resume',
  'reuse',
  'reopen',
  'reverify',
  'rerunreq',
  'na',
  'retext',
  'drop',
  'restage',
  'skip',
];

describe('validateEvent: shape and constants', () => {
  it('exports the closed vocabularies', () => {
    expect(KINDS).toEqual(['ac', 'step', 'extra']);
    expect(NEEDS).toEqual(['design', 'cpd', 'access', 'legal', 'irreversible']);
    expect(ID_RE.test('a.b-c_1')).toBe(true);
    expect(ID_RE.test('')).toBe(false);
    expect(ID_RE.test('x'.repeat(41))).toBe(false);
    expect(ID_RE.test('x'.repeat(40))).toBe(true);
    expect(ID_RE.test('a b')).toBe(false);
    expect(ID_RE.test('a\nb')).toBe(false);
    expect(CHAT_RE.test('https://claude.ai/code/session_abcdef')).toBe(true);
    expect(CHAT_RE.test('https://claude.ai/chat/abcdef')).toBe(true);
    expect(CHAT_RE.test('https://claude.ai/chat/abc')).toBe(false);
    expect(CHAT_RE.test('https://evil.com/https://claude.ai/chat/abcdef')).toBe(false);
    expect(CHAT_RE.test('https://claude.ai/chat/abcdef/extra')).toBe(false);
  });
  it('rejects non-objects, unknown types and a missing ts', () => {
    expect(() => validateEvent(null)).toThrow('event must be an object');
    expect(() => validateEvent('x')).toThrow('event must be an object');
    expect(() => validateEvent({ type: 'nope', ts: 1 })).toThrow('unknown event type: nope');
    expect(() => validateEvent({ type: 'note' })).toThrow('event.ts must be a number');
    expect(() => validateEvent({ type: 'note', ts: '1', item: 'a' })).toThrow(
      'event.ts must be a number',
    );
  });
  it('returns the event itself when valid', () => {
    const e = ev({ type: 'note', item: 'a.1' });
    expect(validateEvent(e)).toBe(e);
  });
});

describe('validateEvent: item id on every item event', () => {
  for (const type of ITEM_TYPES) {
    it(`${type} needs a valid item id`, () => {
      const base: Record<string, unknown> = { type, evidence: 'x', reason: 'r' };
      if (type === 'add') base.kind = 'step';
      if (type === 'block') {
        base.needs = 'cpd';
      }
      expect(() => validateEvent(ev({ ...base, item: '' }))).toThrow(
        `${type} needs an item id (A-Z a-z 0-9 . _ -, up to 40 chars)`,
      );
      expect(() => validateEvent(ev({ ...base }))).toThrow(/needs an item id/);
      expect(() => validateEvent(ev({ ...base, item: 'ok.1' }))).not.toThrow();
    });
  }
});

describe('validateEvent: per-type rules', () => {
  it('add needs a valid kind', () => {
    expect(() => validateEvent(ev({ type: 'add', item: 'a', kind: 'x' }))).toThrow(
      'add needs a valid kind',
    );
    for (const kind of KINDS) {
      expect(() => validateEvent(ev({ type: 'add', item: 'a', kind }))).not.toThrow();
    }
  });
  it('block needs a known category; irreversible only for real irreversible reasons', () => {
    expect(() => validateEvent(ev({ type: 'block', item: 'a', needs: 'x' }))).toThrow(
      'block needs a valid category',
    );
    for (const needs of NEEDS.filter((n) => n !== 'irreversible')) {
      expect(() => validateEvent(ev({ type: 'block', item: 'a', needs }))).not.toThrow();
    }
    expect(() =>
      validateEvent(ev({ type: 'block', item: 'a', needs: 'irreversible', reason: 'a pause' })),
    ).toThrow(/irreversible is only for push, deploy, force, delete or prod data/);
    expect(() => validateEvent(ev({ type: 'block', item: 'a', needs: 'irreversible' }))).toThrow(
      /irreversible is only/,
    );
    expect(() =>
      validateEvent(
        ev({ type: 'block', item: 'a', needs: 'irreversible', reason: 'push to main' }),
      ),
    ).not.toThrow();
  });
  it('enqueue needs a client id and text', () => {
    expect(() => validateEvent(ev({ type: 'enqueue', text: 'x' }))).toThrow(
      'enqueue needs a clientId',
    );
    expect(() => validateEvent(ev({ type: 'enqueue', clientId: 'c1', text: '  ' }))).toThrow(
      'enqueue needs text',
    );
    expect(() =>
      validateEvent(ev({ type: 'enqueue', clientId: 'c1', text: 'do it' })),
    ).not.toThrow();
  });
  it('queue edits need an item id', () => {
    for (const type of ['qedit', 'qmove', 'qup', 'qcancel']) {
      expect(() => validateEvent(ev({ type }))).toThrow(`${type} needs an item id`);
      expect(() => validateEvent(ev({ type, item: 'Q.1' }))).not.toThrow();
    }
  });
  it('ask, answer and dismissq need their text and question id', () => {
    expect(() => validateEvent(ev({ type: 'ask', text: ' ' }))).toThrow(
      'ask needs the question text',
    );
    expect(() => validateEvent(ev({ type: 'ask', text: 'why?' }))).not.toThrow();
    for (const type of ['answer', 'dismissq']) {
      expect(() => validateEvent(ev({ type, text: 'x' }))).toThrow(
        `${type} needs a question id (ASK.n)`,
      );
    }
    expect(() => validateEvent(ev({ type: 'answer', question: 'ASK.1', text: '' }))).toThrow(
      'answer needs text',
    );
    expect(() =>
      validateEvent(ev({ type: 'answer', question: 'ASK.1', text: 'yes' })),
    ).not.toThrow();
    expect(() => validateEvent(ev({ type: 'dismissq', question: 'ASK.1' }))).not.toThrow();
  });
  it('chat accepts only claude.ai links, summary and skip need text, done needs evidence', () => {
    expect(() => validateEvent(ev({ type: 'chat', text: 'https://x.com' }))).toThrow(
      'chat needs a https://claude.ai/code/session_… or /chat/… link',
    );
    expect(() =>
      validateEvent(ev({ type: 'chat', text: ' https://claude.ai/chat/abcdef ' })),
    ).not.toThrow();
    expect(() => validateEvent(ev({ type: 'summary', text: ' ' }))).toThrow(
      'summary needs text (one short line for the widget card)',
    );
    expect(() => validateEvent(ev({ type: 'summary', text: 'Short card line' }))).not.toThrow();
    expect(() => validateEvent(ev({ type: 'skip', item: 'a', reason: ' ' }))).toThrow(
      'skip needs a reason (shown to the owner on hover)',
    );
    expect(() => validateEvent(ev({ type: 'done', item: 'a', evidence: ' ' }))).toThrow(
      'done needs evidence (command, file or link)',
    );
    expect(() => validateEvent(ev({ type: 'done', item: 'a' }))).toThrow(/done needs evidence/);
  });
  it('start, also and switch need a task id', () => {
    for (const type of ['start', 'also', 'switch']) {
      expect(() => validateEvent(ev({ type }))).toThrow(
        'start needs a task id (A-Z a-z 0-9 . _ -, up to 40 chars)',
      );
      expect(() => validateEvent(ev({ type, task: 'SPO-1' }))).not.toThrow();
    }
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any -- untyped ESM wf state */
import { describe, expect, it } from 'vitest';
import { reduce } from '../devflow/core/wf-core.mjs';

const mk = (items: any[], extra: Record<string, unknown> = {}): any => ({
  task: { id: 'T', title: 't', ts: 1 },
  items,
  stall: 0,
  parked: [],
  ...extra,
});
const it_ = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  text: id,
  kind: 'step',
  status: 'todo',
  stage: 'Development',
  ...extra,
});
const run = (s: any, e: Record<string, unknown>) => reduce(s, { ts: 100, ...e } as never) as any;
const get = (s: any, id: string) => s.items.find((i: any) => i.id === id);

describe('needapproval / approve', () => {
  it('needapproval stores a trimmed, capped reason with a default', () => {
    const s = run(mk([it_('a')]), { type: 'needapproval', item: 'a', reason: '  look  ' });
    expect(get(s, 'a').needsApproval).toEqual({ reason: 'look', at: 100 });
    const d = run(mk([it_('a')]), { type: 'needapproval', item: 'a' });
    expect(get(d, 'a').needsApproval.reason).toBe('design not approved by the owner');
    const long = run(mk([it_('a')]), { type: 'needapproval', item: 'a', reason: 'x'.repeat(300) });
    expect(get(long, 'a').needsApproval.reason).toHaveLength(160);
  });
  it('approve needs a pending approval and the owner words (5+ chars)', () => {
    const base = mk([it_('a', { needsApproval: { reason: 'r', at: 1 } }), it_('b')]);
    expect(() => run(base, { type: 'approve', item: 'b', ownerWord: 'approved!' })).toThrow(
      'b: nothing to approve',
    );
    expect(() => run(base, { type: 'approve', item: 'a' })).toThrow(/needs the owner's own words/);
    expect(() => run(base, { type: 'approve', item: 'a', ownerWord: 'ok' })).toThrow(
      /needs the owner's own words/,
    );
    expect(() => run(base, { type: 'approve', item: 'a', ownerWord: 12345 })).toThrow(
      /needs the owner's own words/,
    );
    const s = run(base, { type: 'approve', item: 'a', ownerWord: '  approved by me  ' });
    expect(get(s, 'a').needsApproval).toBeUndefined();
    expect(get(s, 'a').approved).toEqual({ at: 100, word: 'approved by me' });
  });
});

describe('pause / resume', () => {
  it('only an item in progress can be paused, with a default reason; resume needs a pause', () => {
    expect(() => run(mk([it_('a')]), { type: 'pause', item: 'a' })).toThrow(
      'a: only an item in progress can be paused',
    );
    const s = run(mk([it_('a', { status: 'doing' })]), { type: 'pause', item: 'a' });
    expect(get(s, 'a').paused).toEqual({ reason: 'needs the owner answer', at: 100 });
    const r = run(mk([it_('a', { status: 'doing' })]), {
      type: 'pause',
      item: 'a',
      reason: ' why ',
    });
    expect(get(r, 'a').paused.reason).toBe('why');
    const back = run(s, { type: 'resume', item: 'a' });
    expect(get(back, 'a').paused).toBeUndefined();
    expect(() => run(back, { type: 'resume', item: 'a' })).toThrow('a: not paused');
  });
});

describe('qacycle', () => {
  const qa = (extra: Record<string, unknown> = {}) =>
    mk([it_('a', { status: 'done' }), it_('qa.a', { qaOf: 'a', status: 'doing', ...extra })]);
  it('applies to QA items only, in progress, with a PASS or FAIL verdict', () => {
    expect(() =>
      run(mk([it_('a', { status: 'doing' })]), { type: 'qacycle', item: 'a', verdict: 'PASS' }),
    ).toThrow('a: qa cycles apply to Development QA items only');
    expect(() =>
      run(qa({ status: 'done' }), { type: 'qacycle', item: 'qa.a', verdict: 'PASS' }),
    ).toThrow('qa.a: already closed');
    expect(() =>
      run(qa({ status: 'todo' }), { type: 'qacycle', item: 'qa.a', verdict: 'PASS' }),
    ).toThrow(/start it first \(wf doing qa\.a\)/);
    expect(() => run(qa(), { type: 'qacycle', item: 'qa.a', verdict: 'MAYBE' })).toThrow(
      'qa-cycle needs --verdict PASS or FAIL',
    );
    expect(() => run(qa(), { type: 'qacycle', item: 'qa.a', verdict: 'fail', text: '  ' })).toThrow(
      'a FAIL cycle needs the defects (text after the item id)',
    );
  });
  it('records cycles, numbers them and writes the card note', () => {
    let s = run(qa(), { type: 'qacycle', item: 'qa.a', verdict: 'fail', text: ' broken pill ' });
    expect(get(s, 'qa.a').qaCycles).toEqual([
      { n: 1, verdict: 'FAIL', defects: 'broken pill', ts: 100 },
    ]);
    expect(get(s, 'qa.a').note).toBe('QA cycle 1 FAILED: broken pill');
    expect(get(s, 'qa.a').noteAt).toBe(100);
    s = run(s, { type: 'qacycle', item: 'qa.a', verdict: 'pass' });
    expect(get(s, 'qa.a').qaCycles.map((c: any) => c.n)).toEqual([1, 2]);
    expect(get(s, 'qa.a').note).toBe('QA cycle 2 PASS');
    expect(get(s, 'qa.a').status).toBe('doing');
  });
  it('the general dev-qa.N items take cycles too', () => {
    const s = run(mk([it_('dev-qa.1', { status: 'doing' })]), {
      type: 'qacycle',
      item: 'dev-qa.1',
      verdict: 'PASS',
    });
    expect(get(s, 'dev-qa.1').qaCycles).toHaveLength(1);
  });
});

describe('note', () => {
  it('sets, trims, caps and clears the note; progress is clamped and rounded', () => {
    let s = run(mk([it_('a', { status: 'doing' })]), {
      type: 'note',
      item: 'a',
      text: '  hi  ',
      pct: 55.6,
    });
    expect(get(s, 'a').note).toBe('hi');
    expect(get(s, 'a').noteAt).toBe(100);
    expect(get(s, 'a').pct).toBe(56);
    s = run(s, { type: 'note', item: 'a', text: 'x', pct: 150 });
    expect(get(s, 'a').pct).toBe(100);
    s = run(s, { type: 'note', item: 'a', text: 'x', pct: -5 });
    expect(get(s, 'a').pct).toBe(0);
    s = run(s, { type: 'note', item: 'a', text: 'x', pct: 'junk' });
    expect(get(s, 'a').pct).toBe(0);
    s = run(s, { type: 'note', item: 'a', text: 'y'.repeat(300) });
    expect(get(s, 'a').note).toHaveLength(160);
    expect(get(s, 'a').pct).toBe(0);
    s = run(s, { type: 'note', item: 'a', text: '   ' });
    expect(get(s, 'a').note).toBeUndefined();
  });
  it('an automatic note keeps the chat note time and progress', () => {
    const base = mk([it_('a', { status: 'doing', noteAt: 7, pct: 40, note: 'own' })]);
    const s = run(base, { type: 'note', item: 'a', text: 'auto text', auto: true, pct: 90 });
    expect(get(s, 'a').note).toBe('auto text');
    expect(get(s, 'a').autoNote).toBe(true);
    expect(get(s, 'a').noteAt).toBe(7);
    expect(get(s, 'a').pct).toBe(40);
    const own = run(s, { type: 'note', item: 'a', text: 'mine' });
    expect(get(own, 'a').autoNote).toBeUndefined();
    expect(get(own, 'a').noteAt).toBe(100);
  });
});

describe('lock / unlock / need', () => {
  it('lock flags, unlock clears it and moves a Later item into its lane; need drops optional', () => {
    let s = run(mk([it_('a')]), {
      type: 'lock',
      item: 'a',
      ownerWord: 'bud: park this',
    });
    expect(get(s, 'a').locked).toBe(true);
    s = run(s, { type: 'unlock', item: 'a', ownerWord: 'open it now' });
    expect(get(s, 'a').locked).toBeUndefined();
    expect(get(s, 'a').stage).toBe('Development');
    expect(() => run(mk([it_('a')]), { type: 'lock', item: 'a' })).toThrow(/Later takes only/);
    const opt = run(mk([it_('o', { optional: true })]), { type: 'need', item: 'o' });
    expect(get(opt, 'o').optional).toBeUndefined();
  });
});

describe('block / skip / unblock / retext', () => {
  it('block works from todo, doing and blocked only, clearing a pause', () => {
    const s = run(mk([it_('a', { status: 'doing', paused: { reason: 'r', at: 1 } })]), {
      type: 'block',
      item: 'a',
      needs: 'cpd',
      reason: 'waits',
    });
    expect(get(s, 'a')).toMatchObject({ status: 'blocked', needs: 'cpd', reason: 'waits' });
    expect(get(s, 'a').paused).toBeUndefined();
    expect(run(mk([it_('a')]), { type: 'block', item: 'a', needs: 'cpd' }).items[0].reason).toBe(
      '',
    );
    expect(() =>
      run(mk([it_('a', { status: 'done' })]), { type: 'block', item: 'a', needs: 'cpd' }),
    ).toThrow(/invalid transition: block on a \(done\)/);
  });
  it('skip records the reason, na flag and drops the idle live QA of the item', () => {
    const base = mk([
      it_('a'),
      it_('qa.a', { qaOf: 'a' }),
      it_('qa.keep', { qaOf: 'a', note: 'n' }),
    ]);
    const s = run(base, { type: 'skip', item: 'a', reason: 'dup', na: true });
    expect(get(s, 'a')).toMatchObject({ status: 'skipped', reason: 'dup', na: true });
    expect(get(s, 'qa.a')).toBeUndefined();
    expect(get(s, 'qa.keep')).toBeDefined();
    const again = run(s, { type: 'unskip', item: 'a' });
    expect(again).toBeDefined();
    const plain = run(mk([it_('b', { na: true, needs: 'cpd', status: 'blocked' })]), {
      type: 'skip',
      item: 'b',
      reason: 'x',
    });
    expect(get(plain, 'b').na).toBeUndefined();
    expect(get(plain, 'b').needs).toBeUndefined();
  });
  it('a QA item is skipped only by the owner words with force', () => {
    const base = mk([it_('a', { status: 'done' }), it_('qa.a', { qaOf: 'a' })]);
    expect(() => run(base, { type: 'skip', item: 'qa.a', reason: 'x' })).toThrow(
      /QA is never skipped/,
    );
    expect(() =>
      run(base, { type: 'skip', item: 'qa.a', reason: 'x', force: true, ownerWord: 'no' }),
    ).toThrow(/QA is never skipped/);
    expect(
      get(
        run(base, {
          type: 'skip',
          item: 'qa.a',
          reason: 'x',
          force: true,
          ownerWord: 'owner said so',
        }),
        'qa.a',
      ).status,
    ).toBe('skipped');
  });
  it('unblock returns a blocked item to todo and clears needs and reason; retext caps text', () => {
    const s = run(mk([it_('a', { status: 'blocked', needs: 'cpd', reason: 'r' })]), {
      type: 'unblock',
      item: 'a',
    });
    expect(get(s, 'a')).toMatchObject({ status: 'todo' });
    expect(get(s, 'a').needs).toBeUndefined();
    expect(get(s, 'a').reason).toBeUndefined();
    expect(() => run(mk([it_('a')]), { type: 'unblock', item: 'a' })).toThrow(
      /invalid transition: unblock/,
    );
    const t = run(mk([it_('a')]), { type: 'retext', item: 'a', text: 'z'.repeat(400) });
    expect(get(t, 'a').text).toHaveLength(300);
    expect(get(run(mk([it_('a')]), { type: 'retext', item: 'a' }), 'a').text).toBe('');
  });
});

describe('enqueue / ask / answer', () => {
  it('enqueue numbers Q items, is idempotent per clientId and keeps lastAdd', () => {
    let s = run(mk([it_('Q.3', { from: 'owner' })]), {
      type: 'enqueue',
      clientId: 'c1',
      text: 'do it',
    });
    expect(get(s, 'Q.4')).toMatchObject({
      from: 'owner',
      clientId: 'c1',
      status: 'todo',
      kind: 'step',
    });
    expect(s.lastAdd).toBe(100);
    const again = run(s, { type: 'enqueue', clientId: 'c1', text: 'do it' });
    expect(again.items).toHaveLength(s.items.length);
    s = run(s, { type: 'enqueue', clientId: 'c2', text: 'two', ts: 50 });
    expect(get(s, 'Q.5')).toBeDefined();
    expect(s.lastAdd).toBe(100);
  });
  it('ask numbers questions, validates the item id; answer settles once', () => {
    let s = run(mk([it_('a')]), { type: 'ask', text: 'why?', item: 'a' });
    expect(s.questions[0]).toMatchObject({ id: 'ASK.1', status: 'open', item: 'a', askedAt: 100 });
    s = run(s, { type: 'ask', text: 'again?' });
    expect(s.questions[1].id).toBe('ASK.2');
    expect(s.questions[1].item).toBeUndefined();
    expect(() => run(s, { type: 'ask', text: 'x', item: 'bad id!' })).toThrow('ask: bad item id');
    const answered = run(s, { type: 'answer', question: 'ASK.1', text: 'because' });
    expect(answered.questions[0]).toMatchObject({ status: 'answered', answer: 'because' });
    const repeat = run(answered, { type: 'answer', question: 'ASK.1', text: 'other' });
    expect(repeat.questions[0].answer).toBe('because');
    const dismissed = run(s, { type: 'dismissq', question: 'ASK.2' });
    expect(dismissed.questions[1].status).toBe('dismissed');
    expect(() => run(s, { type: 'answer', question: 'ASK.9', text: 'x' })).toThrow(
      'unknown question: ASK.9',
    );
  });
});

describe('reverify / rerunreq', () => {
  it('reverify flags only the dev item, its QA and its own design QA that are done', () => {
    const s = mk([
      it_('a', { status: 'done', evidence: 'ev' }),
      it_('qa.a', { qaOf: 'a', status: 'done', stage: 'Development QA', evidence: 'qe' }),
      it_('dq.a', { qaOf: 'a', status: 'todo', stage: 'Design QA' }),
      it_('b', { status: 'done' }),
    ]);
    const r = run(s, { type: 'reverify', item: 'qa.a' });
    expect(get(r, 'a')).toMatchObject({ reverify: true, reverifyAt: 100, was: 'ev' });
    expect(get(r, 'qa.a')).toMatchObject({ reverify: true, was: 'qe' });
    expect(get(r, 'dq.a').reverify).toBeUndefined();
    expect(get(r, 'b').reverify).toBeUndefined();
  });
  it('reverify needs a done Development-family item', () => {
    expect(() => run(mk([it_('a')]), { type: 'reverify', item: 'a' })).toThrow(
      /invalid transition: reverify/,
    );
    expect(() =>
      run(mk([it_('t', { status: 'done', stage: 'Tests' })]), { type: 'reverify', item: 't' }),
    ).toThrow(/only Development, Design QA and Development QA items are re-verified/);
  });
  it('rerunreq only checks that the item exists', () => {
    expect(() => run(mk([it_('a')]), { type: 'rerunreq', item: 'a' })).not.toThrow();
    expect(() => run(mk([it_('a')]), { type: 'rerunreq', item: 'zz' })).toThrow('unknown item: zz');
  });
});

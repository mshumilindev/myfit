/* eslint-disable @typescript-eslint/no-explicit-any -- untyped ESM wf state */
import { describe, expect, it } from 'vitest';
import { reduce } from '../devflow/core/wf-core.mjs';

const it_ = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  text: id,
  kind: 'step',
  status: 'doing',
  stage: 'Development QA',
  ...extra,
});
const mk = (items: any[], extra: Record<string, unknown> = {}): any => ({
  task: { id: 'T', title: 't', ts: 1 },
  items,
  stall: 0,
  parked: [],
  ...extra,
});
const done = (s: any, item: string, evidence: string, extra: Record<string, unknown> = {}) =>
  reduce(s, { type: 'done', ts: 9, item, evidence, ...extra } as never) as any;
const GOOD = 'screenshots of the live app compared with the design board; verifier PASS';

describe('Development QA evidence', () => {
  const qa = (extra: Record<string, unknown> = {}) =>
    mk([it_('a', { status: 'done', stage: 'Development' }), it_('qa.a', { qaOf: 'a', ...extra })]);
  it('a failed last cycle blocks closing and names the defects', () => {
    const s = qa({ qaCycles: [{ n: 2, verdict: 'FAIL', defects: 'pill wrong', ts: 1 }] });
    expect(() => done(s, 'qa.a', GOOD)).toThrow(
      'qa.a: QA cycle 2 FAILED (pill wrong); fix, run the live check again and record wf qa-cycle qa.a --verdict PASS before closing',
    );
    const ok = qa({ qaCycles: [{ n: 1, verdict: 'PASS', defects: '', ts: 1 }] });
    expect(done(ok, 'qa.a', GOOD).items[1].status).toBe('done');
  });
  it('needs screenshots, the design board and the verifier PASS in the evidence', () => {
    expect(() => done(qa(), 'qa.a', 'tests green; design board; verifier PASS')).toThrow(
      'qa.a: Development QA is proven on the live app: name the screenshots in --evidence',
    );
    expect(() => done(qa(), 'qa.a', 'screenshots only; verifier PASS')).toThrow(
      /compare the live screenshots with the approved design board/,
    );
    expect(() => done(qa(), 'qa.a', 'screenshots of the design board')).toThrow(
      "qa.a: needs the independent verifier's PASS verdict in --evidence",
    );
    expect(() => done(qa(), 'qa.a', 'screenshots design board verifier says fail')).toThrow(
      /needs the independent verifier's PASS/,
    );
    expect(() => done(qa(), 'qa.a', 'screenshots, no UI, verifier PASS')).not.toThrow();
    // owner 02.12 (simplified): a step with no screen is proven by a named test/log/commit and says "no UI"; no verifier needed
    expect(() =>
      done(qa(), 'qa.a', 'no UI: vitest tests/wf-enforce green, commit abc1234'),
    ).not.toThrow();
    expect(() =>
      done(qa(), 'qa.a', 'no UI: vitest tests/wf-enforce green, commit abc1234, verifier PASS'),
    ).not.toThrow();
    expect(() => done(qa(), 'qa.a', 'no UI, verifier PASS')).toThrow(/screenshots/);
    expect(() => done(qa(), 'qa.a', 'no UI: tests green, 0 failed, commit abc1234')).not.toThrow();
    expect(() => done(qa(), 'qa.a', 'no UI: tests green, verifier says fail')).toThrow(
      /screenshots/,
    );
    for (const w of ['screen', 'a .png file', 'shots']) {
      expect(() => done(qa(), 'qa.a', `${w} canvas verifier PASS`)).not.toThrow();
    }
  });
  it('a non-QA development item is not held to the live-app rules', () => {
    const s = mk([it_('a', { stage: 'Development' })]);
    expect(done(s, 'a', 'unit tests').items[0].status).toBe('done');
  });
  it('dev-qa.3 needs dev-qa.1 and dev-qa.2 finished first', () => {
    const open = mk([
      it_('dev-qa.1', { status: 'done' }),
      it_('dev-qa.2', { status: 'todo' }),
      it_('dev-qa.3'),
    ]);
    expect(() => done(open, 'dev-qa.3', GOOD)).toThrow(
      'dev-qa.3: first finish dev-qa.2 on the live app',
    );
    const none = mk([it_('dev-qa.3')]);
    expect(() => done(none, 'dev-qa.3', GOOD)).toThrow(
      'dev-qa.3: first finish dev-qa.1, dev-qa.2 on the live app',
    );
    const ok = mk([
      it_('dev-qa.1', { status: 'done' }),
      it_('dev-qa.2', { status: 'done' }),
      it_('dev-qa.3'),
    ]);
    expect(done(ok, 'dev-qa.3', GOOD).items[2].status).toBe('done');
  });
  it('dev-qa.1 and .2 need the design board, dev-qa.3 needs the verifier', () => {
    expect(() => done(mk([it_('dev-qa.1')]), 'dev-qa.1', 'screenshots only')).toThrow(
      /compare the live screenshots/,
    );
    expect(
      done(mk([it_('dev-qa.2')]), 'dev-qa.2', 'screenshots, design board').items[0].status,
    ).toBe('done');
    expect(() => done(mk([it_('dev-qa.3')]), 'dev-qa.3', 'screenshots design board')).toThrow(
      /needs the independent verifier's PASS/,
    );
  });
});

describe('done: other gates', () => {
  it('needs a verifier verdict when the item asks for one', () => {
    const s = mk([it_('v', { stage: 'Development', verify: true })]);
    expect(() => done(s, 'v', 'ev')).toThrow('v потребує незалежної перевірки з вердиктом PASS');
    expect(done(s, 'v', 'ev', { verdict: 'PASS' }).items[0].status).toBe('done');
  });
  it('a locked todo item cannot be closed directly', () => {
    const s = mk([
      it_('a', { status: 'todo', stage: 'Development' }),
      it_('l', { status: 'todo', stage: 'Later', locked: true }),
    ]);
    expect(() => done(s, 'l', 'ev')).toThrow(/is locked in Later \(bud\)/);
  });
  it('an autoBlocked CI item is closed by the real run directly', () => {
    const s = mk([
      it_('ci.1', { status: 'blocked', autoBlocked: true, stage: 'CI', needs: 'cpd' }),
    ]);
    const out = done(s, 'ci.1', 'CI run 4636282 success');
    expect(out.items[0].status).toBe('done');
    expect(out.items[0].autoBlocked).toBeUndefined();
  });
  it('closing sets time and evidence, drops a pause and the outdated flag', () => {
    const s = mk([
      it_('a', { stage: 'Development', paused: { reason: 'r', at: 1 }, outdated: true }),
    ]);
    const out = done(s, 'a', 'the proof');
    expect(out.items[0]).toMatchObject({ status: 'done', doneAt: 9, evidence: 'the proof' });
    expect(out.items[0].paused).toBeUndefined();
    expect(out.items[0].outdated).toBeUndefined();
  });
  it('a blocked item that is not autoBlocked cannot be closed', () => {
    const s = mk([it_('a', { status: 'blocked', needs: 'cpd', stage: 'Development' })]);
    expect(() => done(s, 'a', 'ev')).toThrow(/invalid transition: done on a \(blocked\)/);
  });
});

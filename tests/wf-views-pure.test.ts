/* eslint-disable @typescript-eslint/no-explicit-any -- untyped ESM wf state */
import { describe, expect, it } from 'vitest';
import {
  isShippedOwnerRequest,
  openDevelopment,
  orderTodo,
  progress,
  renderReport,
  renderStatus,
  taskSwitchBlockers,
  toJournalEntry,
  WATCHDOG_MISSING,
} from '../devflow/core/wf-core.mjs';

const it_ = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  text: id,
  kind: 'step',
  status: 'todo',
  stage: 'Development',
  ...extra,
});
const mk = (items: any[], extra: Record<string, unknown> = {}): any => ({
  task: { id: 'T', title: 't', ts: 1, summary: 'one line' },
  items,
  stall: 0,
  parked: [],
  watchdog: 'trig_1',
  ...extra,
});

describe('progress', () => {
  it('counts done and skipped-na, rounds the percent and reports what is left', () => {
    const s = mk([
      it_('a', { status: 'done' }),
      it_('b', { status: 'skipped', na: true }),
      it_('c', { status: 'skipped' }),
      it_('d'),
    ]);
    expect(progress(s)).toEqual({ done: 2, total: 4, pct: 50, left: 50 });
  });
  it('an empty task is 0% with nothing left; a hidden or reverifying item is not progress', () => {
    expect(progress(mk([]))).toEqual({ done: 0, total: 0, pct: 0, left: 0 });
    expect(progress(mk([it_('a', { status: 'done', reverify: true })]))).toMatchObject({
      done: 0,
      pct: 0,
    });
    expect(
      progress(mk([it_('a', { status: 'done' }), it_('b', { status: 'done' }), it_('c')])),
    ).toMatchObject({
      pct: 67,
      left: 33,
    });
  });
  it('a locked item that waits is outside the total', () => {
    const s = mk([
      it_('a', { status: 'done' }),
      it_('b'),
      it_('l', { stage: 'Later', locked: true }),
    ]);
    expect(progress(s)).toEqual({ done: 1, total: 2, pct: 50, left: 50 });
  });
});

describe('openDevelopment', () => {
  it('lists todo and doing development work only', () => {
    const s = mk([
      it_('a'),
      it_('b', { status: 'doing' }),
      it_('c', { status: 'done' }),
      it_('o', { optional: true }),
      it_('d', { stage: 'Design' }),
      it_('dd', { stage: 'Design', status: 'doing' }),
      it_('t', { stage: 'Tests' }),
      it_('g', { stage: 'CI' }),
    ]);
    expect(openDevelopment(s).map((i: any) => i.id)).toEqual(['a', 'b', 'dd']);
  });
});

describe('orderTodo / toJournalEntry / task switch', () => {
  it('orders ac, then steps, then extras, stable inside a kind', () => {
    const items = [
      it_('e1', { kind: 'extra' }),
      it_('s1'),
      it_('a1', { kind: 'ac' }),
      it_('s2'),
      it_('u', { kind: 'weird' }),
      it_('a2', { kind: 'ac' }),
    ];
    expect(orderTodo(items).map((i: any) => i.id)).toEqual(['a1', 'a2', 's1', 's2', 'u', 'e1']);
  });
  it('the journal keeps ids and categories only, never free text or evidence', () => {
    const e = {
      type: 'done',
      ts: 5,
      item: 'a',
      kind: 'step',
      needs: 'cpd',
      task: 'T',
      ref: 'r',
      question: 'ASK.1',
      text: 'secret',
      evidence: 'secret',
      reason: 'secret',
    };
    expect(toJournalEntry(e)).toEqual({
      type: 'done',
      ts: 5,
      item: 'a',
      kind: 'step',
      needs: 'cpd',
      task: 'T',
      ref: 'r',
      question: 'ASK.1',
    });
    expect(toJournalEntry({ type: 'note', ts: 1 })).toEqual({ type: 'note', ts: 1 });
  });
  it('task switch blockers name doing, reverifying and queued owner items', () => {
    const s = mk([
      it_('a', { status: 'doing' }),
      it_('b', { status: 'done', reverify: true }),
      it_('Q.1', { from: 'owner' }),
      it_('Q.2', { from: 'owner', locked: true }),
      it_('x'),
    ]);
    expect(taskSwitchBlockers(s)).toEqual(['in progress: a', 're-verifying: b', 'in queue: Q.1']);
    expect(taskSwitchBlockers({ items: [] })).toEqual([]);
    expect(taskSwitchBlockers({} as any)).toEqual([]);
  });
  it('a request R.n with a commit hash in the evidence counts as shipped', () => {
    const done = { type: 'done', evidence: 'commit 1b05acef fixed it' };
    expect(isShippedOwnerRequest({ id: 'R.12' }, done)).toBe(true);
    expect(isShippedOwnerRequest({ id: 'R.12' }, { type: 'done', evidence: 'no hash here' })).toBe(
      false,
    );
    expect(
      isShippedOwnerRequest({ id: 'R.12' }, { type: 'note', evidence: 'commit 1b05acef' }),
    ).toBe(false);
    expect(isShippedOwnerRequest({ id: 'X.12' }, done)).toBe(false);
    expect(isShippedOwnerRequest({ id: 'R.x' }, done)).toBe(false);
    expect(isShippedOwnerRequest(undefined, done)).toBe(false);
  });
});

describe('renderStatus', () => {
  it('has no active task', () => {
    expect(renderStatus({ task: null, items: [] } as any)).toBe(
      'wf: немає активної задачі (wf start <id>)',
    );
  });
  it('shows progress, doing, next, blocked and evidence counts', () => {
    const s = mk([
      it_('a', { status: 'done', evidence: 'ev' }),
      it_('b', { status: 'doing', pct: 10, note: 'n', noteAt: Date.now() }),
      it_('c', { status: 'blocked', needs: 'cpd', reason: 'r' }),
      it_('d'),
    ]);
    const out = renderStatus(s);
    expect(out).toContain('T · 1/4 (25%) · лишилось 75%');
    expect(out).toContain('в роботі:    b');
    expect(out).toContain('наступне:    b');
    expect(out).toContain('чекає на мене (1): c[cpd]');
    expect(out).toContain('доказів: 1/1 · без прогресу: 0');
    expect(out).toContain('ДІЯ: роби b (Development)');
    expect(out).not.toContain('картка In progress без свіжого опису');
    expect(out).not.toContain(WATCHDOG_MISSING);
    expect(out).not.toContain('немає короткого опису');
  });
  it('flags missing progress note, summary, watchdog, owner queue, open questions and a stall', () => {
    const s = mk([it_('b', { status: 'doing' }), it_('Q.1', { from: 'owner' })], {
      task: { id: 'T', title: 't', ts: 1 },
      watchdog: undefined,
      stall: 9,
      questions: [
        { id: 'ASK.1', status: 'open' },
        { id: 'ASK.2', status: 'answered' },
      ],
    });
    const out = renderStatus(s);
    expect(out).toContain('! b: прогрес кроку не звітовано');
    expect(out).toContain('! b: картка In progress без свіжого опису');
    expect(out).toContain('черга власника: Q.1');
    expect(out).toContain('відкриті питання (1): ASK.1');
    expect(out).toContain('! немає короткого опису для віджета');
    expect(out).toContain(WATCHDOG_MISSING);
    expect(out).toContain('! довго без прогресу');
    expect(out).toContain('чекає на мене: —');
  });
  it('a pending approval puts the stop banner right under the header and drops the action line', () => {
    const s = mk([it_('a', { needsApproval: { reason: 'r', at: 1 } }), it_('b')]);
    const lines = renderStatus(s).split('\n');
    expect(lines[1]).toMatch(/^⛔ ВСЮ РОБОТУ ЗУПИНЕНО/);
    expect(lines[1]).toContain('a');
    expect(lines.some((l) => l.startsWith('ДІЯ:'))).toBe(false);
  });
  it('a reverifying item is announced', () => {
    const s = mk([it_('a', { status: 'done', reverify: true, reverifyAt: Date.now() })]);
    expect(renderStatus(s)).toContain('! a: re-verifying 0 min');
  });
});

describe('renderReport', () => {
  it('is empty without a task, otherwise a markdown checklist with waiting items', () => {
    expect(renderReport({ task: null, items: [] } as any)).toBe('');
    const s = mk([
      it_('a', { status: 'done' }),
      it_('b', { status: 'doing' }),
      it_('c', { status: 'blocked', needs: 'cpd', reason: 'push' }),
      it_('d', { text: '' }),
    ]);
    const out = renderReport(s, '12:00');
    expect(out).toContain('**Прогрес 12:00 · 1/4 (25%) · лишилось 75%**');
    expect(out).toContain('- [x] a a');
    expect(out).toContain('- [ ] b b — _в роботі_');
    expect(out).toContain('- [ ] c c — _чекає на мене: cpd_');
    expect(out).toContain('- [ ] d');
    expect(out).toContain('**Чекає на мене (1):** c [cpd] push');
    expect(renderReport(mk([it_('a')]))).not.toContain('Чекає на мене');
    expect(renderReport(mk([it_('a')]))).toContain('**Прогрес · 0/1');
  });
});

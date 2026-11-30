/* eslint-disable @typescript-eslint/no-explicit-any -- untyped ESM wf state */
import { describe, expect, it } from 'vitest';
import { decideDegraded, decideStop, decideSummary, FRESH_MS } from '../devflow/core/wf-stop.mjs';

const NOW = 10_000_000_000;
const it_ = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  text: id,
  kind: 'step',
  status: 'todo',
  stage: 'Development',
  ...extra,
});
const st = (items: any[], extra: Record<string, unknown> = {}): any => ({
  task: { id: 'T', title: 't', ts: 1, summary: 's' },
  items,
  stall: 0,
  parked: [],
  watchdog: { trigger: 'trig_1', at: 1 },
  ...extra,
});
const stop = (state: any, extra: Record<string, unknown> = {}) =>
  decideStop({ state, mtimeMs: NOW - 1000, now: NOW, ...extra });

describe('decideStop: when the turn may end', () => {
  it('constant', () => expect(FRESH_MS).toBe(6 * 60 * 60 * 1000));
  it('no task, no items array or a null state never block', () => {
    expect(decideStop({ state: null }).reason).toBe('no active task');
    expect(decideStop({ state: { task: null, items: [] } as any }).reason).toBe('no active task');
    expect(decideStop({ state: { task: { id: 'T' } } as any }).reason).toBe('no active task');
    expect(decideStop({ state: { task: { id: 'T' }, items: {} } as any })).toEqual({
      block: false,
      reason: 'no active task',
    });
  });
  it('a pending approval ends the turn', () => {
    const r = stop(st([it_('a', { needsApproval: { at: 1 } }), it_('b', { status: 'doing' })]));
    expect(r).toEqual({
      block: false,
      reason: 'waiting for the owner approval: all work is stopped by design',
    });
  });
  it('a pause ends the turn only when every item in progress is paused', () => {
    const paused = (extra = {}) =>
      it_('a', { status: 'doing', paused: { reason: 'r', at: 1 }, ...extra });
    expect(stop(st([paused()])).reason).toBe(
      'paused: waiting for the owner answer to the question on the card',
    );
    expect(stop(st([paused()])).block).toBe(false);
    expect(stop(st([paused(), it_('b', { status: 'doing' })])).block).toBe(true);
  });
  it('a missing watchdog blocks, unless the state is stale', () => {
    const s = st([it_('a')], { watchdog: undefined });
    expect(stop(s).block).toBe(true);
    expect(stop(s).reason).toMatch(/^wf: ! НЕМАЄ запланованого Watchdog/);
    const stale = decideStop({ state: s, mtimeMs: NOW - FRESH_MS - 1, now: NOW });
    expect(stale.block).toBe(false);
    expect(decideStop({ state: s, now: NOW }).block).toBe(true);
  });
  it('an item in progress blocks even on a repeated stop; a stale state lets it go', () => {
    const s = st([it_('a', { status: 'doing' })]);
    const r = stop(s, { input: { stop_hook_active: true } });
    expect(r.block).toBe(true);
    expect(r.reason).toContain('Далі: a (in progress, Development)');
    expect(r.reason).toContain('wf done a --evidence');
    expect(r.reason).toContain('wf block a --needs');
    const stale = decideStop({ state: s, mtimeMs: NOW - FRESH_MS - 1, now: NOW });
    expect(stale).toEqual({ block: false, reason: 'stale state' });
    expect(decideStop({ state: s, mtimeMs: NOW - FRESH_MS, now: NOW }).block).toBe(true);
  });
  it('an open todo blocks, but not on a repeated stop, not when optional, not when stale', () => {
    const s = st([it_('a'), it_('b')]);
    const r = stop(s);
    expect(r.block).toBe(true);
    expect(r.reason).toContain('задача T має 2 відкритих пунктів без блокера');
    expect(r.reason).toContain('Далі: a');
    expect(stop(s, { input: { stop_hook_active: true } })).toEqual({
      block: false,
      reason: 'already continued once',
    });
    expect(stop(st([it_('a', { optional: true })]))).toEqual({
      block: false,
      reason: 'nothing open',
    });
    expect(decideStop({ state: s, mtimeMs: NOW - FRESH_MS - 1, now: NOW }).reason).toBe(
      'stale state',
    );
  });
  it('a locked item does not count as open work', () => {
    const s = st([it_('a'), it_('l', { stage: 'Later', locked: true })]);
    expect(stop(s).reason).toContain('має 1 відкритих пунктів');
  });
  it('nothing open and everything done ends the turn', () => {
    expect(stop(st([it_('a', { status: 'done' })]))).toEqual({
      block: false,
      reason: 'nothing open',
    });
  });
});

describe('decideStop: weak blockers and after cpd', () => {
  const blocked = (id: string, extra: Record<string, unknown>) =>
    it_(id, { status: 'blocked', ...extra });
  it('a blocker the tools can lift, or one without a reason, keeps the turn open', () => {
    for (const extra of [
      { needs: 'access', reason: 'no token' },
      { needs: 'cpd', reason: '' },
      { needs: 'cpd' },
      { needs: 'irreversible', reason: 'just waiting' },
    ]) {
      const r = stop(st([blocked('b', extra)]));
      expect(r.block).toBe(true);
      expect(r.reason).toContain('пункт b заблокований без вагомої причини');
      expect(r.reason).toContain(`needs=${extra.needs}`);
    }
  });
  it('a real blocker with a reason lets the turn end', () => {
    expect(stop(st([blocked('b', { needs: 'cpd', reason: 'waits for push' })]))).toEqual({
      block: false,
      reason: 'nothing open',
    });
    expect(stop(st([blocked('b', { needs: 'irreversible', reason: 'push to main' })])).block).toBe(
      false,
    );
    expect(stop(st([blocked('b', { needs: 'legal', reason: 'lawyer' })])).block).toBe(false);
  });
  it('after a real prod deploy, items blocked on cpd are sent back to work (except CI and deploys)', () => {
    const s = st([
      it_('p', { status: 'done', stage: 'Deploy prod', doneAt: 5 }),
      blocked('g', { needs: 'cpd', reason: 'waits for cpd', stage: 'Quality gate' }),
      blocked('c', { needs: 'cpd', reason: 'waits for cpd', stage: 'CI' }),
      blocked('dt', { needs: 'cpd', reason: 'waits for cpd', stage: 'Deploy test' }),
      blocked('dp', { needs: 'cpd', reason: 'waits for cpd', stage: 'Deploy prod' }),
    ]);
    const r = stop(s);
    expect(r.block).toBe(true);
    expect(r.reason).toContain('cpd is done, so go back to what was blocked on it: g.');
    expect(r.reason).not.toContain('g, c');
    const before = st([
      it_('p', { status: 'todo', stage: 'Deploy prod' }),
      blocked('g', { needs: 'cpd', reason: 'waits for cpd', stage: 'Quality gate' }),
    ]);
    expect(stop(before).reason).not.toContain('cpd is done');
    const noTime = st([
      it_('p', { status: 'done', stage: 'Deploy prod' }),
      blocked('g', { needs: 'cpd', reason: 'waits for cpd', stage: 'Quality gate' }),
    ]);
    expect(stop(noTime).block).toBe(false);
  });
});

describe('decideStop: category boundary', () => {
  it('a closed category lets the turn end before the next one starts', () => {
    const s = st(
      [it_('a', { status: 'done', stage: 'Design' }), it_('b', { stage: 'Development' })],
      {
        boundary: { stage: 'Design' },
      },
    );
    const r = stop(s);
    expect(r.block).toBe(false);
    expect(r.reason).toBe('category boundary: «Design» closed; next category «Development» (b)');
  });
  it('inside the same category, or with work in progress, the turn goes on', () => {
    const same = st([it_('a', { stage: 'Development' })], { boundary: { stage: 'Development' } });
    expect(stop(same).block).toBe(true);
    const doing = st([it_('a', { status: 'doing' })], { boundary: { stage: 'Design' } });
    expect(stop(doing).block).toBe(true);
  });
});

describe('decideDegraded', () => {
  it('blocks once per session and never on a repeated stop', () => {
    const base = { degraded: ['recorder off', 'hook fails'], input: { session_id: 's1' } };
    const r = decideDegraded(base) as any;
    expect(r.block).toBe(true);
    expect(r.sid).toBe('s1');
    expect(r.reason).toContain('ЗАПИС ЗАХВОРІВ: recorder off; hook fails.');
    expect(decideDegraded({ ...base, warnedSid: 's1' })).toEqual({ block: false });
    expect(decideDegraded({ ...base, warnedSid: 's2' }).block).toBe(true);
    expect(
      decideDegraded({ ...base, input: { session_id: 's1', stop_hook_active: true } }),
    ).toEqual({
      block: false,
    });
    expect(decideDegraded({ degraded: [], input: {} })).toEqual({ block: false });
    expect(decideDegraded({})).toEqual({ block: false });
    expect((decideDegraded({ degraded: ['x'], input: {} }) as any).sid).toBe('unknown');
    expect(decideDegraded({ degraded: ['x'], input: {}, warnedSid: 'unknown' })).toEqual({
      block: false,
    });
  });
});

describe('decideSummary', () => {
  const noSummary = (extra: Record<string, unknown> = {}) =>
    ({ task: { id: 'T' }, items: [], ...extra }) as any;
  it('blocks a live task without a widget summary', () => {
    const r = decideSummary({ state: noSummary(), mtimeMs: NOW - 1000, now: NOW });
    expect(r.block).toBe(true);
    expect(r.reason).toContain('задача T без короткого опису для віджета');
    expect(r.reason).toContain('node scripts/wf.mjs summary');
  });
  it('lets the turn go for each of the safe cases', () => {
    expect(decideSummary({ input: { stop_hook_active: true }, state: noSummary() })).toEqual({
      block: false,
      reason: 'already continued once',
    });
    expect(decideSummary({ state: null as any }).reason).toBe('no active task');
    expect(decideSummary({ state: { task: null, items: [] } as any }).reason).toBe(
      'no active task',
    );
    expect(decideSummary({ state: { task: { id: 'T' }, items: 'x' } as any }).reason).toBe(
      'no active task',
    );
    expect(
      decideSummary({ state: noSummary(), mtimeMs: NOW - FRESH_MS - 1, now: NOW }).reason,
    ).toBe('stale state');
    expect(decideSummary({ state: noSummary({ task: { id: 'T', summary: ' ok ' } }) }).reason).toBe(
      'has summary',
    );
    expect(decideSummary({ state: noSummary(), linearSummary: 'from linear' }).reason).toBe(
      'has summary',
    );
    expect(decideSummary({ state: noSummary(), linearSummary: '   ' }).block).toBe(true);
    expect(decideSummary({ state: noSummary({ task: { id: 'T', summary: '  ' } }) }).block).toBe(
      true,
    );
  });
});

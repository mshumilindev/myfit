/* eslint-disable @typescript-eslint/no-explicit-any -- untyped ESM wf events */
/** "bud" (blocked until done): locked items wait until every other item is closed. */
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  emptyState,
  reduce,
  nextItem,
  progress,
  isLockedNow,
  approvalPending,
  developmentOpen,
} from '../devflow/core/wf-core.mjs';
import { budOf, budLabelOf } from '../devflow/core/wf-intake.mjs';
import { decideStop as realDecideStop } from '../devflow/core/wf-stop.mjs';

const withWatchdog = (f: (a: never) => unknown) => (a: { state?: object }) =>
  f({ ...a, state: a.state && { watchdog: { trigger: 't' }, ...a.state } } as never) as {
    block: boolean;
    reason: string;
  };
const decideStop = withWatchdog(realDecideStop as never);

const item = (id: string, status: string, extra: object = {}) => ({
  id,
  text: id,
  kind: 'step',
  status,
  stage: 'Development',
  ...extra,
});
const state = (items: object[]) => ({
  task: { id: 'T', title: 't', ts: 1 },
  items,
  stall: 0,
  parked: [],
});

describe('locked items (bud)', () => {
  it('is locked while any other item is todo, doing or blocked', () => {
    for (const other of ['todo', 'doing', 'blocked']) {
      const s: any = state([item('a', other), item('L.1', 'todo', { locked: true })]);
      expect(isLockedNow(s.items, s.items[1])).toBe(true);
    }
  });

  it('opens when everything else is closed; skipped steps do not hold it', () => {
    const s: any = state([
      item('a', 'done'),
      item('b', 'skipped'),
      item('L.1', 'todo', { locked: true }),
    ]);
    expect(isLockedNow(s.items, s.items[2])).toBe(false);
    expect(nextItem(s).id).toBe('L.1');
  });

  it('cannot start early, and is never the next step while locked', () => {
    const s: any = state([item('a', 'todo'), item('L.1', 'todo', { locked: true })]);
    expect(nextItem(s).id).toBe('a');
    expect(() => reduce(s, { type: 'doing', ts: 2, item: 'L.1' } as never)).toThrow(/locked/);
  });

  it('does not block other work and does not hold the stop hook', () => {
    const s: any = state([item('a', 'done'), item('L.1', 'todo', { locked: true })]);
    s.items.push(item('b', 'blocked'));
    const r = decideStop({ input: {}, state: s, mtimeMs: Date.now(), now: Date.now() });
    expect(r.block).toBe(false);
    s.items.push(item('c', 'todo'));
    expect(decideStop({ input: {}, state: s, mtimeMs: Date.now(), now: Date.now() }).block).toBe(
      true,
    );
  });

  it('counts in the total but never as done; lock and unlock events work', () => {
    let s: any = state([item('a', 'done'), item('b', 'todo')]);
    s = reduce(s, { type: 'lock', ts: 3, item: 'b', ownerWord: 'bud' } as never);
    expect(s.items[1].locked).toBe(true);
    expect(progress(s)).toMatchObject({ done: 1, total: 2, pct: 50 });
    s = reduce(s, { type: 'unlock', ts: 4, item: 'b', ownerWord: 'open it now' } as never);
    expect(s.items[1].locked).toBeUndefined();
  });

  it('adding a locked item does not make finished work outdated', () => {
    let s: any = state([item('a', 'done')]);
    s = reduce(s, {
      type: 'add',
      ts: 5,
      item: 'L.1',
      kind: 'extra',
      text: 'x',
      locked: true,
      ownerWord: 'bud',
    } as never);
    expect(s.lastAdd).toBeUndefined();
  });
});

describe('bud command', () => {
  it('parses "bud: text" only at the start of a message', () => {
    expect(budOf('bud: name the plugin')).toBe('name the plugin');
    expect(budOf('  BUD : a\nb')).toBe('a\nb');
    expect(budOf('we said bud: no')).toBeNull();
    expect(budOf('bud:')).toBeNull();
    expect(budLabelOf('x')).toBe('Later: x');
  });
});

describe('snapshot of locked items', () => {
  it('counts them apart, flags them, and never offers one as the next step', async () => {
    const { summarize } = await import('../devflow/bin/wf-snapshot.mjs');
    const items: any[] = [item('a', 'todo'), item('L.1', 'todo', { locked: true })];
    const s: any = summarize('T', items, true, null, Date.now(), []);
    expect(s.locked).toBe(1);
    expect(s.blocks.find((b: any) => b.id === 'L.1')).toMatchObject({
      locked: true,
      lockedNow: true,
    });
    expect(JSON.stringify(s.next)).not.toContain('L.1');
    const open: any = summarize('T', [item('a', 'done'), items[1]], true, null, Date.now(), []);
    expect(open.locked).toBe(0);
    expect(open.blocks[1].lockedNow).toBe(false);
  });
});

describe('there is always something in progress', () => {
  it('closing a step starts the next one in order; a locked item is never picked early', async () => {
    const { mkdtempSync, readFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { run } = await import('../devflow/bin/wf.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'wf-auto-'));
    run(['start', 'SPO-9', 'auto'], { dir });
    run(['add', 'D1', '--text', 'first'], { dir });
    run(['add', 'D2', '--text', 'second'], { dir });
    run(['add', 'L.1', '--text', 'later', '--locked', '--owner', 'bud', '--feature', 'Later'], {
      dir,
    });
    run(['doing', 'D1'], { dir });
    run(['done', 'D1', '--evidence', 'proof'], { dir });
    const read = () => JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8'));
    // owner rule 29.11: a finished development item waits for Development QA PASS before the next one starts
    expect(read().qaPending).toBe(true);
    expect(read().items.filter((i: any) => i.status === 'doing')).toEqual([]);
    writeFileSync(join(dir, 'wf.json'), JSON.stringify({ ...read(), qaPending: false }));
    run(['doing', 'D2', '--note', 'auto-started after QA PASS', '--reseal'], { dir });
    let doing = read().items.filter((i: any) => i.status === 'doing');
    expect(doing.map((i: any) => i.id)).toEqual(['D2']);
    expect(doing[0].note).toMatch(/auto-started/);
    run(['done', 'D2', '--evidence', 'proof'], { dir });
    doing = read().items.filter((i: any) => i.status === 'doing');
    // the category just closed: the pause for the owner's review is respected, and the locked item is not picked
    expect(doing.map((i: any) => i.id)).not.toContain('L.1');
  });
});

describe('in-progress card', () => {
  it('carries the category and a title cut at a word, not mid-word', async () => {
    const { summarize } = await import('../devflow/bin/wf-snapshot.mjs');
    const long =
      'Native widget: loading screen with live milestones, idle state, window never covers the chat composer or the message field of any open chat';
    const items: any[] = [
      { ...item('WL.5', 'doing', { stage: 'Development · Widget loading screen' }), text: long },
    ];
    const s: any = summarize('T', items, true, null, Date.now(), []);
    expect(s.doingCards[0].stage).toBe('Development · Widget loading screen');
    expect(s.doingCards[0].label.endsWith('…')).toBe(true);
    expect(s.doingCards[0].label).not.toMatch(/ \S{1,2}…$/);
    expect(s.next.stage).toBe('Development · Widget loading screen');
  });
});

describe('Later is sacred (owner 30.11)', () => {
  const base = () =>
    reduce(reduce(emptyState(), { type: 'start', ts: 1, task: 'T', title: 't' } as never), {
      type: 'add',
      ts: 2,
      item: 'L.1',
      kind: 'extra',
      text: 'x',
      locked: true,
      ownerWord: 'bud: later please',
    } as never);
  it('a locked item can be neither started, closed, blocked, skipped nor paused', () => {
    for (const type of ['doing', 'skip', 'block', 'na', 'pause', 'needapproval']) {
      expect(() =>
        reduce(base(), { type, ts: 3, item: 'L.1', reason: 'r', needs: 'access' } as never),
      ).toThrow(/Later/);
    }
  });
  it('locking or adding a locked item needs the owner word "bud"', () => {
    const s = reduce(emptyState(), { type: 'start', ts: 1, task: 'T', title: 't' } as never);
    expect(() =>
      reduce(s, {
        type: 'add',
        ts: 2,
        item: 'L.1',
        kind: 'extra',
        text: 'x',
        locked: true,
      } as never),
    ).toThrow(/bud/);
    const s2 = reduce(s, { type: 'add', ts: 2, item: 'a', kind: 'extra', text: 'x' } as never);
    expect(() => reduce(s2, { type: 'lock', ts: 3, item: 'a' } as never)).toThrow(/bud/);
  });
  it('a started item cannot be locked and restage into Later is refused', () => {
    let s = reduce(emptyState(), { type: 'start', ts: 1, task: 'T', title: 't' } as never);
    s = reduce(s, { type: 'add', ts: 2, item: 'a', kind: 'extra', text: 'x' } as never);
    expect(() => reduce(s, { type: 'restage', ts: 3, item: 'a', stage: 'Later' } as never)).toThrow(
      /bud/,
    );
    s = reduce(s, { type: 'doing', ts: 3, item: 'a' } as never);
    expect(() => reduce(s, { type: 'lock', ts: 4, item: 'a', ownerWord: 'bud' } as never)).toThrow(
      /started/,
    );
  });
});

describe('approval wait ends with the item (owner 30.11)', () => {
  it('a skipped item that waited for approval no longer stops the work', () => {
    let s = reduce(emptyState(), { type: 'start', ts: 1, task: 'T', title: 't' } as never);
    s = reduce(s, { type: 'add', ts: 2, item: 'a', kind: 'extra', text: 'x' } as never);
    s = reduce(s, { type: 'needapproval', ts: 3, item: 'a', reason: 'r' } as never);
    expect(approvalPending(s as never)).toHaveLength(1);
    s = reduce(s, { type: 'skip', ts: 4, item: 'a', reason: 'not needed' } as never);
    expect(approvalPending(s as never)).toHaveLength(0);
  });
});

describe('Later guards, second pass (owner 30.11)', () => {
  const locked = () =>
    reduce(reduce(emptyState(), { type: 'start', ts: 1, task: 'T', title: 't' } as never), {
      type: 'add',
      ts: 2,
      item: 'L.1',
      kind: 'extra',
      text: 'x',
      locked: true,
      ownerWord: 'bud: later',
    } as never);
  it('unlock needs the owner words', () => {
    expect(() => reduce(locked(), { type: 'unlock', ts: 3, item: 'L.1' } as never)).toThrow(
      /owner's word/,
    );
    const s: any = reduce(locked(), {
      type: 'unlock',
      ts: 3,
      item: 'L.1',
      ownerWord: 'open it',
    } as never);
    expect(s.items[0].locked).toBeUndefined();
  });
  it('adding an unlocked item to Later, or restaging to "later" in any case, is refused', () => {
    const s = reduce(emptyState(), { type: 'start', ts: 1, task: 'T', title: 't' } as never);
    expect(() =>
      reduce(s, {
        type: 'add',
        ts: 2,
        item: 'a',
        kind: 'extra',
        text: 'x',
        stage: 'Later',
      } as never),
    ).toThrow(/Later takes only/);
    const s2 = reduce(s, { type: 'add', ts: 2, item: 'a', kind: 'extra', text: 'x' } as never);
    for (const st of ['later', 'LATER', 'Later · x'])
      expect(() => reduce(s2, { type: 'restage', ts: 3, item: 'a', stage: st } as never)).toThrow(
        /bud/,
      );
  });
});

describe('na drops the untouched live QA of the item that is not needed (owner 30.11)', () => {
  it('a not-needed item leaves no qa square that would hold the next item back', () => {
    const items = [
      { id: 'P.1', text: 'probe', kind: 'extra', status: 'todo', stage: 'Development · Probe' },
      {
        id: 'qa.P.1',
        text: 'Live QA of P.1',
        kind: 'step',
        status: 'todo',
        qaOf: 'P.1',
        stage: 'Development QA',
      },
    ];
    const state = reduce(
      { items, qaPerItem: true } as never,
      {
        type: 'na',
        ts: 1,
        item: 'P.1',
        reason: 'probe',
      } as never,
    );
    expect(state.items.map((i: { id: string }) => i.id)).toEqual(['P.1']);
    expect(state.items[0].status).toBe('skipped');
  });
});

describe('an item blocked on the owner cpd does not hold back a new design (owner 30.11)', () => {
  it('developmentOpen ignores blocked-for-cpd but still counts other blocked items', () => {
    const base = { kind: 'step', stage: 'Development', text: 't' };
    const state = {
      items: [
        { ...base, id: 'E1', status: 'blocked', needs: 'cpd' },
        { ...base, id: 'E2', status: 'blocked', needs: 'access' },
      ],
    };
    expect(developmentOpen(state as never).map((i: { id: string }) => i.id)).toEqual(['E2']);
  });
});

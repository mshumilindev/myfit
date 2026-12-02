import { describe, expect, it } from 'vitest';
import { triage } from '../devflow/bin/wf-watchdog.mjs';

const NOW = 1_000_000_000;
const mk = (items: object[]) => ({ task: 'T', items, lastAdd: 0 });

describe('watchdog start triage', () => {
  it('is quiet when one fresh item runs with progress', () => {
    const st = mk([{ id: 'a', status: 'doing', noteAt: NOW - 60_000, pct: 40 }]);
    expect(triage(st, NOW)).toEqual([]);
  });
  it('flags an owner request that hangs in To do (owner 30.11)', () => {
    const st = mk([
      { id: 'a', status: 'doing', noteAt: NOW - 60_000, pct: 40 },
      { id: 'R.7', status: 'todo' },
    ]);
    expect(triage(st, NOW).join()).toMatch(/OWNER REQUESTS OPEN R\.7.*commit <sha>/);
  });
  it('flags nothing doing while work is open', () => {
    expect(triage(mk([{ id: 'a', status: 'todo' }]), NOW)[0]).toMatch(/NOTHING DOING/);
  });
  it('flags stale and parallel doing items', () => {
    const st = mk([
      { id: 'a', status: 'doing', noteAt: NOW - 30 * 60_000, pct: 10 },
      { id: 'b', status: 'doing', noteAt: NOW - 60_000, pct: 10 },
    ]);
    const out = triage(st, NOW).join('\n');
    expect(out).toMatch(/2 DOING/);
    expect(out).toMatch(/STALE DOING a/);
  });
  it('flags blocked without reason', () => {
    expect(triage(mk([{ id: 'x', status: 'blocked' }]), NOW).join()).toMatch(/BLOCKED/);
  });
});

describe('unattended auto-started items (owner 30.11)', () => {
  // @ts-expect-error untyped ESM
  const core = import('../devflow/core/wf-core.mjs');
  const MIN = 60_000;
  const mk = (note: string, noteAt: number, extra = {}) => ({
    task: { id: 'T' },
    items: [{ id: 'a', status: 'doing', note, noteAt, startedAt: noteAt, ...extra }],
  });
  it('flags an auto-started item after 3 min, not before, and not once the chat has its own note', async () => {
    const { unattendedItems } = await core;
    const auto = 'starting a (auto-started after the previous step closed)';
    expect(unattendedItems(mk(auto, 0), 2 * MIN)).toEqual([]);
    expect(unattendedItems(mk(auto, 0), 4 * MIN)).toEqual([{ id: 'a', minutes: 4 }]);
    expect(unattendedItems(mk('drawing the bento board', 0), 30 * MIN)).toEqual([]);
    expect(unattendedItems(mk(auto, 0, { autoNote: true }), 30 * MIN)).toEqual([]);
  });
  it('the watcher repeats the nag every 3 minutes until the chat reports', async () => {
    // @ts-expect-error untyped ESM
    const { signal } = await import('../devflow/bin/wf-watch.mjs');
    const st = mk('starting a (auto-started after the previous step closed)', 0);
    let r = signal(null, 0, { state: st, alive: true });
    r = signal(r.next, 4 * MIN, { state: st, alive: true });
    expect(r.line).toMatch(/^UNATTENDED a/);
    r = signal(r.next, 5 * MIN, { state: st, alive: true });
    expect(r.line).toBeNull();
    r = signal(r.next, 7.5 * MIN, { state: st, alive: true });
    expect(r.line).toMatch(/^UNATTENDED a/);
  });
});

describe('pending approval stops everything (owner 30.11)', () => {
  const st = {
    task: { id: 'T' },
    items: [
      { id: 'd1', status: 'done', needsApproval: { reason: 'design', at: 1 } },
      { id: 'x', status: 'doing' },
    ],
  };
  it('the watcher repeats APPROVAL-STOP every 3 min and triage lists it', async () => {
    // @ts-expect-error untyped ESM
    const { signal } = await import('../devflow/bin/wf-watch.mjs');
    let r = signal(null, 0, { state: st, alive: true });
    r = signal(r.next, 4 * 60_000, { state: st, alive: true });
    expect(r.line).toMatch(/^APPROVAL-STOP d1/);
    r = signal(r.next, 5 * 60_000, { state: st, alive: true });
    expect(r.line).toBeNull();
    r = signal(r.next, 8 * 60_000, { state: st, alive: true });
    expect(r.line).toMatch(/^APPROVAL-STOP d1/);
    expect(triage(st as never).join('\n')).toMatch(/APPROVAL-STOP d1/);
  });
  it('the Stop hook lets the turn end so the owner can answer, even with an item in progress', async () => {
    // @ts-expect-error untyped ESM
    const { decideStop } = await import('../devflow/core/wf-stop.mjs');
    const withDoing = { ...st, watchdog: true, items: [...st.items, { id: 'y', status: 'doing' }] };
    expect(decideStop({ state: withDoing, mtimeMs: Date.now() }).block).toBe(false);
    const noPending = {
      ...withDoing,
      items: withDoing.items.map((i) => ({ ...i, needsApproval: undefined })),
    };
    expect(decideStop({ state: noPending, mtimeMs: Date.now() }).block).toBe(true);
  });
});

describe('IDLE-WORK nag (owner 30.11)', () => {
  const MIN = 60_000;
  const state = (extra: object = {}) => ({
    task: { id: 'T' },
    items: [{ id: 'a', status: 'doing', ...extra }],
  });
  it('repeats every 2 minutes while open work is untouched, and stays quiet on paused or approval waits', async () => {
    const { signal } = await import('../devflow/bin/wf-watch.mjs');
    const s = state();
    let r = signal(null, 0, { state: s, alive: true });
    r = signal(r.next, 1 * MIN, { state: s, alive: true });
    expect(r.line).toBeNull();
    r = signal(r.next, 2 * MIN, { state: s, alive: true });
    expect(r.line).toMatch(/IDLE-WORK a/);
    r = signal(r.next, 3 * MIN, { state: s, alive: true });
    expect(r.line === null || !/IDLE-WORK/.test(r.line)).toBe(true);
    r = signal(r.next, 4 * MIN, { state: s, alive: true });
    expect(r.line).toMatch(/IDLE-WORK a/);
    const p = state({ paused: { reason: 'q', at: 0 } });
    let q = signal(null, 0, { state: p, alive: true });
    q = signal(q.next, 5 * MIN, { state: p, alive: true });
    expect(q.line === null || !/IDLE-WORK/.test(q.line)).toBe(true);
  });
});

describe('wake chain (owner 30.11): a stale stamp is shouted by triage', () => {
  it('reports WAKE-CHAIN DEAD when the stamp is older than 3 min while work is open', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'wake-'));
    const prev = process.env.WF_STATE_DIR;
    process.env.WF_STATE_DIR = dir;
    try {
      const now = 10_000_000;
      const state = {
        task: { id: 'T' },
        items: [{ id: 'a', status: 'doing', note: 'x', noteAt: now, ts: now }],
      };
      writeFileSync(join(dir, 'wake.json'), JSON.stringify({ at: now - 5 * 60000 }));
      expect(triage(state, now).join(' ')).toMatch(/WAKE-CHAIN DEAD 5 min/);
      writeFileSync(join(dir, 'wake.json'), JSON.stringify({ at: now - 60000 }));
      expect(triage(state, now).join(' ')).not.toMatch(/WAKE-CHAIN/);
    } finally {
      if (prev === undefined) delete process.env.WF_STATE_DIR;
      else process.env.WF_STATE_DIR = prev;
    }
  });
});

describe('watchdog replies are tiny English (owner 30.11, R.212)', () => {
  it('wf wake answers with one short English line; idle says there is nothing to reply', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { run } = await import('../devflow/bin/wf.mjs');
    const { WATCHDOG_MESSAGE } = await import('../devflow/bin/wf-watchdog.mjs');
    expect(WATCHDOG_MESSAGE).toBe('wf wake');
    const dir = mkdtempSync(join(tmpdir(), 'wake-msg-'));
    expect(run(['wake'], { dir }).out).toBe('idle · no reply');
    run(['start', 'T-9', 't', '--no-branch'], { dir });
    run(['add', 'D1', '--text', 'first'], { dir });
    expect(run(['wake'], { dir }).out).toMatch(/^ok \d+% · \d+ open$/);
    // owner 02.12 (R.248): only owner-gated work left -> the chain stops instead of ticking forever
    run(['block', 'D1', '--needs', 'access', '--reason', 'waiting for the owner'], { dir });
    expect(run(['wake'], { dir }).out).toMatch(/^stop chain · only owner-gated steps left/);
  });

  it('a chain whose picture never changes ends itself after 5 identical wakes (owner 02.12, R.262)', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { run } = await import('../devflow/bin/wf.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'wake-stall-'));
    run(['start', 'T-8', 't', '--no-branch'], { dir });
    run(['add', 'D1', '--text', 'first'], { dir });
    const outs = Array.from({ length: 7 }, () => run(['wake'], { dir }).out);
    expect(outs[0]).toMatch(/^ok \d+% · 1 open$/);
    expect(outs[5]).toMatch(/^stop chain · nothing changed/);
    run(['add', 'D2', '--text', 'second'], { dir });
    expect(run(['wake'], { dir }).out).toMatch(/^ok \d+% · 2 open$/);
  });

  it('progress inside a running step keeps the chain alive; a stalled chain re-arms with --device ok and stays quiet about WAKE-CHAIN DEAD (R.262)', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { run } = await import('../devflow/bin/wf.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'wake-prog-'));
    run(['start', 'T-7', 't', '--no-branch'], { dir });
    run(['add', 'D1', '--text', 'first'], { dir });
    run(['doing', 'D1'], { dir });
    // a new chat note + pct each time is progress even though no status changes
    for (let i = 1; i <= 8; i++) {
      run(['note', 'D1', `step ${i}`, '--pct', String(i * 10)], { dir });
      expect(run(['wake'], { dir }).out).toMatch(/^ok /);
    }
    // the same picture 6 times in a row ends the chain and leaves the marker
    const outs = Array.from({ length: 6 }, () => run(['wake'], { dir }).out);
    expect(outs[5]).toMatch(/^stop chain · nothing changed/);
    // a stale wake stamp must not call for the chain that was ended on purpose
    writeFileSync(join(dir, 'wake.json'), JSON.stringify({ at: Date.now() - 10 * 60000 }));
    expect(run(['add', 'D2', '--text', 'second'], { dir }).out).not.toMatch(/WAKE-CHAIN DEAD/);
    // explicit re-arm: counter and marker are gone, first wake is ok again
    expect(run(['wake', '--device', 'ok'], { dir }).out).toMatch(/^ok /);
    expect(run(['wake'], { dir }).out).toMatch(/^ok /);
  });

  it('a lost computer link stops the chain until the owner is back (owner 02.12, R.261)', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { run } = await import('../devflow/bin/wf.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'wake-lost-'));
    run(['start', 'T-9', 't', '--no-branch'], { dir });
    run(['add', 'D1', '--text', 'first'], { dir });
    expect(run(['wake'], { dir }).out).toMatch(/^ok \d+% · 1 open$/);
    expect(run(['wake', '--device', 'lost'], { dir }).out).toMatch(
      /^stop chain · computer link lost/,
    );
    // the marker persists: later wakes stay stopped even without the flag
    expect(run(['wake'], { dir }).out).toMatch(/^stop chain · computer link lost/);
    expect(run(['wake', '--device', 'ok'], { dir }).out).toMatch(/^ok \d+% · 1 open$/);
  });
});

describe('every wf command shouts when open work has no live wake chain (owner 02.12)', () => {
  it('prefixes the output with WAKE-CHAIN DEAD when the stamp is stale and work is open, not when fresh', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { run } = await import('../devflow/bin/wf.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'wake-dead-'));
    run(['start', 'T-8', 't', '--no-branch'], { dir });
    run(['add', 'D1', '--text', 'first'], { dir });
    writeFileSync(join(dir, 'wake.json'), JSON.stringify({ at: Date.now() - 10 * 60000 }));
    expect(run(['note', 'D1', 'x'], { dir }).out).toMatch(/^WAKE-CHAIN DEAD/);
    writeFileSync(join(dir, 'wake.json'), JSON.stringify({ at: Date.now() }));
    expect(run(['note', 'D1', 'y'], { dir }).out).not.toMatch(/WAKE-CHAIN/);
  });
});

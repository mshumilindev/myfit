import { describe, expect, it } from 'vitest';
import { triage } from '../devflow/bin/wf-watchdog.mjs';

const NOW = 1_000_000_000;
const mk = (items: object[]) => ({ task: 'T', items, lastAdd: 0 });

describe('watchdog start triage', () => {
  it('is quiet when one fresh item runs with progress', () => {
    const st = mk([{ id: 'a', status: 'doing', noteAt: NOW - 60_000, pct: 40 }]);
    expect(triage(st, NOW)).toEqual([]);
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

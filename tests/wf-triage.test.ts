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

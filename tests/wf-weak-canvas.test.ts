/* eslint-disable @typescript-eslint/no-explicit-any -- untyped ESM wf state */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { reduce } from '../devflow/core/wf-core.mjs';
import { run } from '../devflow/bin/wf.mjs';

const base = () => ({ task: { id: 'T', title: 't', ts: 1 }, items: [], stall: 0, parked: [] });

describe('weak-spot registry (owner 29.11)', () => {
  it('records a problem, numbers it W.n and keeps it open until a fix with evidence', () => {
    let s: any = reduce(
      base() as any,
      { type: 'weak', ts: 1, text: 'card without link', source: 'owner' } as never,
    );
    s = reduce(s, { type: 'weak', ts: 2, text: 'second' } as never);
    expect(s.weak.map((w: any) => [w.id, w.status])).toEqual([
      ['W.1', 'open'],
      ['W.2', 'open'],
    ]);
    s = reduce(s, { type: 'weakfix', ts: 3, weak: 'W.1', evidence: 'test' } as never);
    expect(s.weak[0]).toMatchObject({ status: 'fixed', fix: 'test' });
    expect(() => reduce(s, { type: 'weak', ts: 4, text: '  ' } as never)).toThrow(/text/);
    expect(() => reduce(s, { type: 'weakfix', ts: 5, weak: 'W.9' } as never)).toThrow(/unknown/);
  });
});

describe('a design never closes without its canvas link', () => {
  it('rejects done on a design item until wf canvas, accepts it after', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wfc-'));
    const wf = (...a: string[]) => run(a, { dir });
    wf('start', 'T-1', 't', '--no-branch');
    wf('add', 'D.1', '--kind', 'extra', '--stage', 'Design', '--text', 'design x');
    const blocked = wf('block', 'D.1', '--needs', 'design', '--reason', 'owner approves');
    expect(blocked.code).not.toBe(0);
    expect(blocked.out).toMatch(/canvas link/);
    wf('canvas', 'D.1', 'https://claude.ai/artifact/x');
    expect(wf('block', 'D.1', '--needs', 'design', '--reason', 'owner approves').code).toBe(0);
  });
});

describe('watchdog liveness (owner 29.11: 24/7, never silently dead)', () => {
  it('pid 0, a stale beat and a missing file are not alive; a fresh live pid is', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { isAlive, heartbeatFile } = await import('../devflow/bin/wf-watchdog.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'wfa-'));
    expect(isAlive(dir)).toBe(false);
    writeFileSync(heartbeatFile(dir), JSON.stringify({ pid: 0, ts: Date.now() }));
    expect(isAlive(dir)).toBe(false);
    writeFileSync(
      heartbeatFile(dir),
      JSON.stringify({ pid: process.pid, ts: Date.now() - 10 * 60_000 }),
    );
    expect(isAlive(dir)).toBe(false);
    writeFileSync(heartbeatFile(dir), JSON.stringify({ pid: process.pid, ts: Date.now() }));
    expect(isAlive(dir)).toBe(true);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any -- untyped ESM wf state */
import { mkdtempSync, readFileSync } from 'node:fs';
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

describe('bud items get no QA square (owner 29.11)', () => {
  it('does not create a live-QA item for an item whose text is a bud', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-bud-'));
    const wf = (...a: string[]) => run(a, { dir });
    wf('start', 'T-9', 't', '--no-branch');
    wf('add', 'B.1', '--kind', 'extra', '--text', 'bud: continuous self-improvement');
    wf('add', 'B.2', '--kind', 'extra', '--text', 'a normal development step');
    wf('qa-sync');
    const ids = JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8')).items.map(
      (i: { id: string }) => i.id,
    );
    expect(ids).toContain('qa.B.2');
    expect(ids).not.toContain('qa.B.1');
  });
});

describe('owner messages: design vs development (owner 29.11)', () => {
  it('files a request about how something looks as Design, a fix as Development', async () => {
    const { stageOfMessage } = await import('../devflow/core/wf-intake.mjs');
    expect(stageOfMessage('треба ще мати вид кластера, ховер ефекти і анімацію')).toBe('Design');
    expect(stageOfMessage('design lab має робити фони як у додатку')).toBe('Design');
    expect(stageOfMessage('виправ ховер у дашборді, тест падає')).toBe('Development');
    expect(stageOfMessage('вотчдог злетів, перевір')).toBe('Development');
    expect(stageOfMessage('запусти cpd')).toBe('Development');
  });
});

describe('an item that extends an earlier one is marked (owner 29.11)', () => {
  it('stores amends only for an existing item and detects amending phrasing', async () => {
    const { amendsOf } = await import('../devflow/core/wf-intake.mjs');
    expect(amendsOf('і ще, ховер ефекти')).toBe(true);
    expect(amendsOf('також додай анімацію')).toBe(true);
    expect(amendsOf('зроби новий екран')).toBe(false);
    const dir = mkdtempSync(join(tmpdir(), 'wf-am-'));
    const wf = (...a: string[]) => run(a, { dir });
    wf('start', 'T-8', 't', '--no-branch');
    wf('add', 'A.1', '--kind', 'extra', '--text', 'first');
    wf('add', 'A.2', '--kind', 'extra', '--text', 'more', '--amends', 'A.1');
    wf('add', 'A.3', '--kind', 'extra', '--text', 'ghost', '--amends', 'Z.9');
    const items = JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8')).items;
    const by = (id: string) => items.find((i: { id: string }) => i.id === id);
    expect(by('A.2').amends).toBe('A.1');
    expect(by('A.3').amends).toBeUndefined();
  });
});

describe('status flags a design request filed under Development (owner 29.11)', () => {
  it('warns with the restage command, and not for design-stage or dev-marker items', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-mf-'));
    const wf = (...a: string[]) => run(a, { dir });
    wf('start', 'T-7', 't', '--no-branch');
    wf('add', 'R.1', '--kind', 'extra', '--text', 'hover effects and cluster animation');
    wf('add', 'R.2', '--kind', 'extra', '--text', 'fix a bug in the hover');
    const out = wf('status').out;
    expect(out).toMatch(/R\.1: looks like a design request filed under Development/);
    expect(out).not.toMatch(/R\.2: looks like a design/);
  });
});

describe('development order is hard (owner 29.11)', () => {
  it('--force alone cannot start new development while QA of a finished item is open; with the owner quote it can', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-ord-'));
    const wf = (...a: string[]) => run(a, { dir });
    wf('start', 'T-6', 't', '--no-branch');
    wf('add', 'D.1', '--kind', 'extra', '--text', 'first build step');
    wf('add', 'D.2', '--kind', 'extra', '--text', 'second build step');
    wf('doing', 'D.1', '--force');
    wf('done', 'D.1', '--evidence', 'x');
    wf('qa-sync');
    const blocked = wf('doing', 'D.2', '--force');
    expect(blocked.code).not.toBe(0);
    expect(blocked.out).toMatch(/live QA of the finished item is still open/);
  });

  it('cannot dodge the order by blocking first, nor by a cpd block without a deploy reason', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-ord2-'));
    const wf = (...a: string[]) => run(a, { dir });
    wf('start', 'T-7', 't', '--no-branch');
    wf('add', 'D.1', '--kind', 'extra', '--text', 'first build step');
    wf('add', 'D.2', '--kind', 'extra', '--text', 'second build step');
    wf('doing', 'D.1', '--force');
    wf('done', 'D.1', '--evidence', 'x');
    wf('qa-sync');
    wf('block', 'D.2', '--needs', 'access', '--reason', 'x');
    expect(wf('doing', 'D.2').code).not.toBe(0);
    wf('unblock', 'D.2');
    wf('block', 'qa.D.1', '--needs', 'cpd', '--reason', 'waits');
    expect(wf('doing', 'D.2').code).not.toBe(0);
    wf('unblock', 'qa.D.1');
    wf('block', 'qa.D.1', '--needs', 'cpd', '--reason', 'waiting for product owner');
    expect(wf('doing', 'D.2').code).not.toBe(0);
    wf('unblock', 'qa.D.1');
    expect(wf('drop', 'qa.D.1').code).not.toBe(0);
    wf('block', 'qa.D.1', '--needs', 'cpd', '--reason', 'will push back later');
    expect(wf('doing', 'D.2').code).not.toBe(0);
    wf('unblock', 'qa.D.1');
    expect(wf('skip', 'qa.D.1', '--reason', 'x', '--force').code).not.toBe(0);
    wf('block', 'qa.D.1', '--needs', 'cpd', '--reason', 'needs deploy to prod to prove it');
    expect(wf('doing', 'D.2').code).toBe(0);
  });

  it('no other door frees the line: dropqa --hours 0, restage/add into Development QA, reopen, also/switch', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-ord3-'));
    const wf = (...a: string[]) => run(a, { dir });
    wf('start', 'T-9', 't', '--no-branch');
    wf('add', 'D.1', '--kind', 'extra', '--text', 'first build step');
    wf('add', 'D.2', '--kind', 'extra', '--text', 'second build step');
    wf('doing', 'D.1', '--force');
    wf('done', 'D.1', '--evidence', 'x');
    wf('qa-sync');
    wf('dropqa', '--hours', '0');
    expect(wf('doing', 'D.2').code).not.toBe(0);
    expect(wf('restage', 'D.2', 'Development QA').code).not.toBe(0);
    expect(
      wf('add', 'E.1', '--kind', 'extra', '--stage', 'Development QA', '--text', 'x').code,
    ).not.toBe(0);
    wf('reopen', 'D.1', '--reason', 'x');
    expect(wf('doing', 'D.2').code).not.toBe(0);
    wf('also', 'T-10', 'other');
    wf('switch', 'T-9');
    expect(wf('doing', 'D.2').code).not.toBe(0);
  });

  it('QA of a finished item stays armed whatever is done to the item afterwards', () => {
    const mk = () => {
      const dir = mkdtempSync(join(tmpdir(), 'wf-arm-'));
      const wf = (...a: string[]) => run(a, { dir });
      wf('start', 'T-11', 't', '--no-branch');
      wf('add', 'D.1', '--kind', 'extra', '--text', 'first build step');
      wf('add', 'D.2', '--kind', 'extra', '--text', 'second build step');
      wf('doing', 'D.1', '--force');
      wf('done', 'D.1', '--evidence', 'x');
      wf('qa-sync');
      return wf;
    };
    let wf = mk();
    expect(wf('drop', 'D.1', '--force').code).not.toBe(0);
    expect(wf('doing', 'D.2').code).not.toBe(0);
    wf = mk();
    wf('reopen', 'D.1', '--reason', 'x');
    wf('unblock', 'D.1');
    expect(wf('doing', 'D.2').code).not.toBe(0);
    wf = mk();
    wf('reopen', 'D.1', '--reason', 'x');
    wf('skip', 'D.1', '--reason', 'nah');
    expect(wf('doing', 'D.2').code).not.toBe(0);
    wf = mk();
    expect(
      wf('add', 'qa.Z', '--kind', 'extra', '--stage', 'Development QA', '--text', 'x').code,
    ).not.toBe(0);
  });

  it('lock+block+doing and work started before the previous item finished cannot close past an open QA', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-ord4-'));
    const wf = (...a: string[]) => run(a, { dir });
    wf('start', 'T-12', 't', '--no-branch');
    wf('add', 'D.1', '--kind', 'extra', '--text', 'first build step');
    wf('add', 'D.2', '--kind', 'extra', '--text', 'second build step');
    wf('add', 'D.3', '--kind', 'extra', '--text', 'third build step');
    wf('doing', 'D.1', '--force');
    wf('doing', 'D.2', '--force');
    wf('done', 'D.1', '--evidence', 'x');
    wf('qa-sync', '--since', '6');
    expect(wf('done', 'D.2', '--evidence', 'x').code).not.toBe(0);
    wf('lock', 'D.3', '--owner', 'bud');
    wf('block', 'D.3', '--needs', 'access', '--reason', 'x');
    expect(wf('doing', 'D.3').code).not.toBe(0);
  });
});

describe('Design QA waits for the built feature (owner 29.11)', () => {
  it('cannot start while development is open, and sits after Development', async () => {
    const { STAGE_CANON } = await import('../devflow/core/wf-core.mjs');
    expect(STAGE_CANON.indexOf('Design QA')).toBeGreaterThan(STAGE_CANON.indexOf('Development'));
    const dir = mkdtempSync(join(tmpdir(), 'wf-dq-'));
    const wf = (...a: string[]) => run(a, { dir });
    wf('start', 'T-5', 't', '--no-branch');
    wf('add', 'G.1', '--kind', 'extra', '--stage', 'Design', '--text', 'design y');
    wf('canvas', 'G.1', 'https://claude.ai/artifact/x');
    wf('done', 'G.1', '--force', '--evidence', 'x');
    wf('add', 'B.1', '--kind', 'extra', '--text', 'build y');
    wf('qa-sync');
    const r = wf('doing', 'dq.G.1');
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/Design QA needs the built feature/);
  });
});

describe('next step never offers QA of an unfinished item (owner 29.11)', () => {
  it('skips qa.<id> while its item is not done', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-nx-'));
    const wf = (...a: string[]) => run(a, { dir });
    wf('start', 'T-4', 't', '--no-branch');
    wf('add', 'N.1', '--kind', 'extra', '--text', 'build n');
    wf('qa-sync');
    expect(wf('status').out).not.toMatch(/наступне:\s+qa\.N\.1/);
  });
});

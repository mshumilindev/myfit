import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { kickRecheck, openWork } from '../devflow/bin/wf-watchdog.mjs';

const stale = (devStatus: string) => ({
  task: { id: 'T', title: 't', ts: 1 },
  lastAdd: 20,
  items: [
    { id: 'tests.1', text: 't', kind: 'step', status: 'done', stage: 'Tests', doneAt: 10 },
    { id: 'R.1', text: 'r', kind: 'step', status: devStatus, stage: 'Development', doneAt: 20 },
  ],
});

describe('kickRecheck reconciles "outdated and nobody proving it"', () => {
  const root = process.cwd();
  it('does nothing without a task or without outdated local steps', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kick-'));
    expect(kickRecheck(dir, root, null)).toBe('none');
    expect(kickRecheck(dir, root, { task: { id: 'T' }, items: [] })).toBe('none');
  });
  it('waits while development is open (the recheck would refuse anyway)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kick-'));
    expect(kickRecheck(dir, root, stale('doing'))).toBe('waits-development');
  });
  it('waits for the live QA of the finished item instead of running tests that would be refused', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kick-'));
    const st = {
      ...stale('done'),
      qaPerItem: true,
      items: [
        ...stale('done').items,
        {
          id: 'qa.R.1',
          text: 'q',
          kind: 'step',
          status: 'todo',
          stage: 'Development QA',
          qaOf: 'R.1',
        },
      ],
    };
    expect(kickRecheck(dir, root, st)).toBe('waits-qa');
  });
  it('reports running when a live recheck holds the lock (no second start)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kick-'));
    writeFileSync(join(dir, 'recheck.lock'), String(process.pid));
    expect(kickRecheck(dir, root, stale('done'))).toBe('running');
  });
});

describe('openWork counts outdated steps a local recheck can prove (R.256)', () => {
  it('is not zero while tests.1 is outdated', () => {
    expect(openWork(stale('done'))).toBe(1);
  });
});

describe('an outdated step that went back to doing is still re-proved (R.259)', () => {
  const resumed = () => {
    const s = stale('done');
    s.items[0].status = 'doing';
    return s;
  };
  it('reproveItems keeps it, so recheck, wake and the daemon do not forget it', async () => {
    const { reproveItems, staleItems } = await import('../devflow/core/wf-core.mjs');
    expect(staleItems(resumed() as never).length).toBe(0);
    expect(reproveItems(resumed() as never).map((i: { id: string }) => i.id)).toEqual(['tests.1']);
  });
  it('wake starts the recheck for it (nothing else would)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kick-'));
    writeFileSync(join(dir, 'recheck.lock'), String(process.pid));
    expect(kickRecheck(dir, process.cwd(), resumed())).toBe('running');
  });
});

describe('openWork when the recheck is held by an owner-blocked QA (R.259)', () => {
  it('does not count the outdated steps nobody can prove, so the wake chain can end', () => {
    const s = stale('done');
    (s as { qaPerItem?: boolean }).qaPerItem = true;
    s.items.push({
      id: 'qa.R.1',
      text: 'q',
      kind: 'step',
      status: 'doing',
      stage: 'Development QA',
      qaOf: 'R.1',
    } as never);
    expect(openWork(s)).toBeGreaterThan(0); // an open QA is work
  });
});

import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs without types
import { buildSnapshot, etaOf, paceOf } from '../devflow/bin/wf-snapshot.mjs';

const MIN = 60000;
const now = 10_000_000_000;
const done = (minAgo: number) => ({ type: 'done', ts: now - minAgo * MIN });
const items = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `T.${i}`, status: 'todo' }));

describe('wf snapshot pace and ETA', () => {
  it('has no estimate with fewer than three usable gaps', () => {
    expect(paceOf([done(10), done(5)], now)).toBeNull();
    expect(etaOf(items(4), null, now)).toMatch(/n\/a/);
  });

  it('ignores idle gaps longer than 15 minutes', () => {
    const events = [done(50), done(20), done(18), done(16), done(14)];
    const pace = paceOf(events, now);
    expect(pace?.samples).toBe(3);
    expect(pace?.median).toBeCloseTo(2, 5);
  });

  it('gives a range that shrinks by the time since the last finished item', () => {
    const pace = paceOf([done(8), done(6), done(4), done(2)], now);
    expect(etaOf(items(5), pace, now)).toMatch(/≈ .*left/);
    const later = etaOf(items(5), pace, now + 4 * MIN);
    expect(later).toMatch(/≈ .*left/);
  });

  it('names blocked items instead of counting them', () => {
    const pace = paceOf([done(8), done(6), done(4), done(2)], now);
    expect(etaOf([{ id: 'B', status: 'blocked' }], pace, now)).toBe('Waiting on 1 blocked');
    expect(etaOf([{ id: 'D', status: 'done' }], pace, now)).toBeNull();
  });
});

describe('promptsOf', () => {
  it('builds copy-ready prompts for open, blocked and cpd work', async () => {
    const { promptsOf } = await import('../devflow/bin/wf-snapshot.mjs');
    const task = {
      task: 'SPO-1',
      active: true,
      blocks: [
        { id: 'A.1', text: 'one', status: 'todo', why: '' },
        { id: 'A.2', text: 'two', status: 'blocked', why: 'Waiting on: access' },
        { id: 'A.3', text: 'three', status: 'done', why: '' },
      ],
    };
    const out = promptsOf([task], [{ name: 'main', kind: 'cpd', ahead: 2, subject: '' }]);
    expect(out.map((p: { label: string }) => p.label)).toEqual([
      'Finish 1 open in SPO-1',
      'Unblock A.2',
      'cpd',
    ]);
    expect(out[0].text).toContain('A.1');
    expect(out[2].text).toBe('cpd');
  });
});

describe('classifyBranch', () => {
  const now = Date.parse('2026-11-28T00:00:00Z');
  const fresh = '2026-11-27T00:00:00Z';
  const old = '2026-10-01T00:00:00Z';
  const linear = {
    'SPO-1': { status: 'In Progress', type: 'started' },
    'SPO-2': { status: 'Deployed to prod', type: 'completed' },
    'SPO-3': { status: 'Backlog', type: 'backlog' },
  };
  it('Linear closed wins over a fresh commit, started wins over an old one', async () => {
    const { classifyBranch } = await import('../devflow/bin/wf-snapshot.mjs');
    expect(classifyBranch({ name: 'spo-2-x', subject: '', date: fresh }, linear, now).kind).toBe(
      'stale',
    );
    expect(classifyBranch({ name: 'spo-1-x', subject: '', date: old }, linear, now).kind).toBe(
      'dev',
    );
  });
  it('backlog and unknown tasks fall back to commit age and carry the Linear status', async () => {
    const { classifyBranch } = await import('../devflow/bin/wf-snapshot.mjs');
    const b = classifyBranch({ name: 'spo-3-x', subject: 's', date: fresh }, linear, now);
    expect(b.kind).toBe('dev');
    expect(b.subject).toBe('[Backlog] s');
    expect(classifyBranch({ name: 'no-task', subject: '', date: old }, linear, now).kind).toBe(
      'stale',
    );
  });
});

describe('staleIds', () => {
  it('marks downstream items done before a later add, not the ones done after it', async () => {
    const { staleIds } = await import('../devflow/bin/wf-snapshot.mjs');
    const items = [
      { id: 'D1', text: 'build', status: 'done' },
      { id: 'T1', text: 'tests green', status: 'done' },
      { id: 'C1', text: 'ci run', status: 'done' },
      { id: 'N1', text: 'new work', status: 'todo' },
    ];
    const ev = [
      { type: 'done', item: 'T1', ts: 10 },
      { type: 'add', item: 'N1', ts: 20 },
      { type: 'done', item: 'C1', ts: 30 },
    ];
    expect([...staleIds(items, ev)]).toEqual(['T1']);
  });
});

describe('reopened steps are outdated, not blocked (owner 29.11)', () => {
  it('a done CI step flagged outdated is stale whatever the clock says', async () => {
    const { staleIds } = await import('../devflow/bin/wf-snapshot.mjs');
    const items = [
      { id: 'C1', text: 'ci run', status: 'done', stage: 'CI', outdated: true, doneAt: 50 },
    ];
    expect([...staleIds(items, [])]).toEqual(['C1']);
  });
});

describe('progress excludes outdated downstream items', () => {
  it('does not count a stale tests item as done and reports it as re-run', async () => {
    const { summarize } = await import('../devflow/bin/wf-snapshot.mjs');
    const items = [
      { id: 'D1', text: 'build', status: 'done' },
      { id: 'T1', text: 'tests green', status: 'done' },
      { id: 'N1', text: 'new work', status: 'todo' },
    ];
    const ev = [
      { type: 'done', item: 'T1', ts: 10 },
      { type: 'add', item: 'N1', ts: 20 },
    ];
    const t = summarize('SPO-1', items, true, null, 100, ev);
    expect(t.done).toBe(1);
    expect(t.rerun).toBe(1);
    expect(t.pct).toBe(33);
  });
});

describe('aboutOf (what a step is and whether it must still be done)', () => {
  it('explains purpose and state for todo, blocked and stale-done items', async () => {
    const { aboutOf } = await import('../devflow/bin/wf-snapshot.mjs');
    expect(aboutOf({ id: 'T1', text: 'tests green', status: 'todo' }, false)).toMatch(
      /Test step.*Not started.*has to be done/,
    );
    expect(
      aboutOf({ id: 'G1', text: 'x', status: 'blocked', needs: 'cpd', reason: 'push' }, false),
    ).toMatch(/needs cpd.*Only the owner/);
    expect(
      aboutOf({ id: 'T1', text: 'tests green', status: 'done', evidence: 'ok' }, true),
    ).toMatch(/must be run again/);
  });
});

describe('insightsOf (SPO-639 N.3-N.5)', () => {
  const now = 10_000_000_000;
  const ev = (type: string, item: string, ago: number) => ({ type, item, ts: now - ago * 60000 });
  it('summarises the session, builds the feed and flags a stall', async () => {
    const { insightsOf } = await import('../devflow/bin/wf-snapshot.mjs');
    const items = [
      { id: 'A', text: 'first', status: 'done' },
      { id: 'B', text: 'second', status: 'todo' },
    ];
    const r = insightsOf(
      [ev('add', 'A', 60), ev('doing', 'A', 50), ev('done', 'A', 30)],
      items,
      now,
    );
    expect(r.session).toMatchObject({ added: 1, done: 1 });
    expect(r.session.slowest[0]).toMatchObject({ item: 'A', min: 20 });
    expect(r.changes[0].type).toBe('done');
    expect(r.stalled).toBe(true);
    const fresh = insightsOf([ev('done', 'A', 2)], items, now);
    expect(fresh.stalled).toBe(false);
    expect(insightsOf([ev('done', 'A', 90)], [{ id: 'A', status: 'done' }], now).stalled).toBe(
      false,
    );
  });
});

describe('stage of an item (SPO-639 V.62)', () => {
  it('explicit stage and id prefix beat the legacy keyword guess', async () => {
    const { stageOf } = await import('../devflow/bin/wf-snapshot.mjs');
    expect(stageOf({ id: 'N.4', text: 'feed of CI changes', stage: 'Development' })).toBe(
      'Development',
    );
    expect(stageOf({ id: 'deploy-prod.1', text: 'anything' })).toBe('Deploy prod');
    expect(stageOf({ id: 'ci.1', text: 'anything' })).toBe('CI');
  });
  it('old items without a stage still land in their familiar section', async () => {
    const { stageOf } = await import('../devflow/bin/wf-snapshot.mjs');
    expect(stageOf({ id: 'W1', text: 'Semgrep blocks quality' })).toBe('CI');
    expect(stageOf({ id: 'X', text: 'Risk register' })).toBe('Risk');
    expect(stageOf({ id: 'Y', text: 'Implement the thing' })).toBe('Development');
  });
  it('wf add files a new item under Development unless a stage is passed', async () => {
    const { buildEvent, parseArgs } = await import('../devflow/bin/wf.mjs');
    expect(buildEvent('add', parseArgs(['X.1', '--text', 'a']), 1).stage).toBe('Development');
    expect(buildEvent('add', parseArgs(['X.2', '--stage', 'Tests']), 1).stage).toBe('Tests');
  });
});

describe('nextStepOf (SPO-639 T.1)', () => {
  const none = new Set<string>();
  it('open development work comes before tests, CI and cpd', async () => {
    const { nextStepOf } = await import('../devflow/bin/wf-snapshot.mjs');
    const items = [
      { id: 'A', text: 'build it', status: 'todo', stage: 'Development' },
      { id: 'tests.1', text: 'run tests', status: 'todo', stage: 'Tests' },
      { id: 'ci.1', text: 'ci green', status: 'todo', stage: 'CI' },
    ];
    expect(nextStepOf('T-1', items, none)).toMatchObject({
      kind: 'work',
      id: 'A',
      stage: 'Development',
    });
  });
  it('tests are work, CI and deploy are the owner word cpd, blocked is owner, empty is complete', async () => {
    const { nextStepOf } = await import('../devflow/bin/wf-snapshot.mjs');
    const done = { id: 'A', text: 'x', status: 'done', stage: 'Development' };
    expect(
      nextStepOf('T-1', [done, { id: 't', text: 'tests', status: 'todo', stage: 'Tests' }], none)
        .kind,
    ).toBe('work');
    const ci = nextStepOf(
      'T-1',
      [done, { id: 'c', text: 'ci', status: 'todo', stage: 'CI' }],
      none,
    );
    expect(ci).toMatchObject({ kind: 'cpd', prompt: 'cpd' });
    expect(
      nextStepOf(
        'T-1',
        [done, { id: 'c', text: 'ci', status: 'blocked', needs: 'cpd', stage: 'CI' }],
        none,
      ).kind,
    ).toBe('cpd');
    expect(
      nextStepOf(
        'T-1',
        [done, { id: 'd', text: 'design', status: 'blocked', needs: 'design', stage: 'Design' }],
        none,
      ).kind,
    ).toBe('owner');
    expect(nextStepOf('T-1', [done], none).kind).toBe('complete');
  });
  it('an outdated done step counts as open again', async () => {
    const { nextStepOf } = await import('../devflow/bin/wf-snapshot.mjs');
    const r = nextStepOf(
      'T-1',
      [{ id: 't', text: 'tests', status: 'done', stage: 'Tests' }],
      new Set(['t']),
    );
    expect(r).toMatchObject({ kind: 'work', id: 't' });
  });
});

describe('project identity in the snapshot', () => {
  it('names the project and carries the wordmark files the config names', () => {
    const snap = buildSnapshot({ root: process.cwd(), label: 'test' });
    expect(typeof snap.project.name).toBe('string');
    expect(snap.project.name.length).toBeGreaterThan(0);
    expect(snap.project.logo).toMatch(/^logo\/.+\.png$/);
    expect(snap.project.logoLight).toMatch(/^logo\/.+\.png$/);
  }, 60000);
});

describe('paused item in the snapshot (R.182)', () => {
  it('keeps the paused flag and reason on the item and leaves the in-progress cards (like approval)', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const root = mkdtempSync(join(tmpdir(), 'pz-'));
    mkdirSync(join(root, '.claude', 'state'), { recursive: true });
    const wf = {
      task: 'T-1',
      items: [
        {
          id: 'a',
          kind: 'ac',
          text: 'pick one',
          status: 'doing',
          paused: { reason: 'option A or B', at: now },
        },
        { id: 'b', kind: 'ac', text: 'next', status: 'todo' },
      ],
      applied: 0,
    };
    writeFileSync(join(root, '.claude', 'state', 'wf.json'), JSON.stringify(wf));
    const snap = buildSnapshot({ root, now, label: 'test' });
    const t = snap.tasks[0];
    const a = t.blocks.find((i: { id: string }) => i.id === 'a');
    expect(a.paused).toBe(true);
    expect(a.pausedReason).toBe('option A or B');
    // owner 30.11 (live screenshot): a paused item shows only in the Paused card, never twice
    expect(t.doingCards.find((c: { id: string }) => c.id === 'a')).toBeUndefined();
    // and it is not the "in progress"/next card either: the next step is the other open item
    expect(t.next.id).toBe('b');
  });
});

describe('watchdog liveness in a recycled cloud container', () => {
  it('the wake chain stamp counts as alive when the daemon heartbeat is older', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { buildSnapshot } = await import('../devflow/bin/wf-snapshot.mjs');
    const root = mkdtempSync(join(tmpdir(), 'wf-live-'));
    const dir = join(root, '.claude', 'state');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'watchdog.json'), JSON.stringify({ ts: 1000 }));
    writeFileSync(join(dir, 'wake.json'), JSON.stringify({ at: 5000 }));
    const snap = buildSnapshot({ root, now: 6000 }) as { watchdog: { ts: number } | null };
    expect(snap.watchdog?.ts).toBe(5000);
    writeFileSync(join(dir, 'watchdog.json'), JSON.stringify({ ts: 9000 }));
    expect((buildSnapshot({ root, now: 9500 }) as { watchdog: { ts: number } }).watchdog.ts).toBe(
      9000,
    );
  });
});

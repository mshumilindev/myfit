import { describe, expect, it } from 'vitest';

// @ts-expect-error plain .mjs
const mod = import('../devflow/bin/wf-pipeline-sync.mjs');
const run = (id: number, status: string, conclusion: string | null = null) => ({
  id,
  status,
  conclusion,
  head_sha: 'dfaa0f19aaaa',
});

describe('pipeline steps follow their GitHub runs (R.252)', () => {
  it('a running run starts the step and sets a note; a queued run too', async () => {
    const { plan } = await mod;
    const items = [{ id: 'ci.1', status: 'todo' }];
    const ops = plan(items, { 'ci.1': [run(7, 'in_progress')] });
    expect(ops.map((o: { op: string }) => o.op)).toEqual(['doing', 'note']);
    expect(ops[1].text).toMatch(/CI run 7 on dfaa0f1 is in_progress/);
  });
  it('does not start a second doing item while another one runs', async () => {
    const { plan } = await mod;
    const items = [
      { id: 'x', status: 'doing' },
      { id: 'ci.1', status: 'todo' },
    ];
    // another item is already doing: no second doing and no note on a step that is not doing
    expect(plan(items, { 'ci.1': [run(7, 'queued')] })).toEqual([]);
  });
  it('a green run closes the step with the run id; already proven steps are left alone', async () => {
    const { plan } = await mod;
    const ok = plan([{ id: 'deploy-prod.1', status: 'doing' }], {
      'deploy-prod.1': [run(9, 'completed', 'success')],
    });
    expect(ok).toEqual([
      { id: 'deploy-prod.1', op: 'done', text: expect.stringContaining('run 9') },
    ]);
    const again = plan([{ id: 'deploy-prod.1', status: 'done', evidence: 'run 9 success' }], {
      'deploy-prod.1': [run(9, 'completed', 'success')],
    });
    expect(again).toEqual([]);
  });
  it('a failed run is noted on the open step with the run id; a blocked step and no run mean no action', async () => {
    const { plan } = await mod;
    const bad = plan([{ id: 'gate.20', status: 'doing' }], {
      'gate.20': [run(3, 'completed', 'failure')],
    });
    expect(bad[0]).toMatchObject({ id: 'gate.20', op: 'note' });
    expect(bad[0].text).toMatch(/run 3 .*failure/);
    expect(
      plan([{ id: 'gate.20', status: 'blocked' }], { 'gate.20': [run(3, 'completed', 'failure')] }),
    ).toEqual([]);
    expect(plan([{ id: 'ci.1', status: 'todo' }], { 'ci.1': [] })).toEqual([]);
  });
});

describe('CI-only gates follow the CI jobs of the pushed HEAD (R.253)', () => {
  const ci = { id: 11, head_sha: 'dfaa0f19aaaa' };
  const ok = (name: string) => ({ name, conclusion: 'success' });
  it('reopens and closes a gate once every matching job is green, with the run id', async () => {
    const { gatePlan } = await mod;
    const items = [{ id: 'gate.5', status: 'done', evidence: 'CI run 5 old' }];
    const jobs = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ok(`Client tests ${n}/8`));
    const ops = gatePlan(items, ci, jobs);
    expect(ops.map((o: { op: string }) => o.op)).toEqual(['reopen', 'done']);
    expect(ops[1].text).toMatch(/CI run 11 on dfaa0f1: 8 job/);
  });
  it('waits while one job is red or running, skips proven gates, ignores a missing run', async () => {
    const { gatePlan } = await mod;
    const items = [{ id: 'gate.5', status: 'done', evidence: 'CI run 11 ok' }];
    expect(gatePlan(items, ci, [ok('Client tests 1/8')])).toEqual([]);
    expect(
      gatePlan([{ id: 'gate.7', status: 'done', evidence: 'x' }], ci, [
        { name: 'Patch coverage', conclusion: null },
      ]),
    ).toEqual([]);
    expect(gatePlan(items, undefined, [])).toEqual([]);
  });
});

describe('the pipeline walks itself inside the cpd window (R.254)', () => {
  it('dispatches test after a green CI and prod after a green test deploy, only with the window open', async () => {
    const { dispatchPlan } = await mod;
    const green = (id: number) => ({ id, status: 'completed', conclusion: 'success' });
    expect(dispatchPlan({ 'ci.1': [green(1)] }, false)).toEqual([]);
    expect(dispatchPlan({ 'ci.1': [green(1)] }, true)).toEqual(['test']);
    expect(dispatchPlan({ 'ci.1': [green(1)], 'deploy-test.1': [green(2)] }, true)).toEqual([
      'prod',
    ]);
    expect(
      dispatchPlan(
        { 'ci.1': [green(1)], 'deploy-test.1': [green(2)], 'deploy-prod.1': [green(3)] },
        true,
      ),
    ).toEqual([]);
  });
  it('never dispatches while CI runs or failed, nor prod while test runs or failed', async () => {
    const { dispatchPlan } = await mod;
    const r = (status: string, conclusion: string | null) => ({ id: 1, status, conclusion });
    expect(dispatchPlan({ 'ci.1': [r('in_progress', null)] }, true)).toEqual([]);
    expect(dispatchPlan({ 'ci.1': [r('completed', 'failure')] }, true)).toEqual([]);
    const ci = [r('completed', 'success')];
    expect(dispatchPlan({ 'ci.1': ci, 'deploy-test.1': [r('in_progress', null)] }, true)).toEqual(
      [],
    );
    expect(
      dispatchPlan({ 'ci.1': ci, 'deploy-test.1': [r('completed', 'failure')] }, true),
    ).toEqual([]);
  });
});

describe('review fixes (R.252-254 verifier)', () => {
  it('starts only one doing item per pass, even when two steps run', async () => {
    const { plan } = await mod;
    const ops = plan(
      [
        { id: 'ci.1', status: 'todo' },
        { id: 'gate.20', status: 'todo' },
      ],
      { 'ci.1': [run(1, 'in_progress')], 'gate.20': [run(2, 'in_progress')] },
    );
    expect(ops.filter((o: { op: string }) => o.op === 'doing')).toHaveLength(1);
  });
  it('a red run keeps the step open as doing with a note, never an owner-gated block, and is not repeated', async () => {
    const { plan } = await mod;
    const ops = plan([{ id: 'ci.1', status: 'todo' }], {
      'ci.1': [run(4, 'completed', 'failure')],
    });
    expect(ops.map((o: { op: string }) => o.op)).toEqual(['doing', 'note']);
    expect(ops.some((o: { op: string }) => o.op === 'block')).toBe(false);
    const again = plan(
      [{ id: 'ci.1', status: 'doing', note: 'CI run 4 on dfaa0f1 failure: fix' }],
      { 'ci.1': [run(4, 'completed', 'failure')] },
    );
    expect(again).toEqual([]);
  });
  it('a cpd word given after the push does not cover that older commit', async () => {
    const { dispatchPlan } = await mod;
    const ci = {
      id: 1,
      status: 'completed',
      conclusion: 'success',
      created_at: '2026-12-02T00:00:00Z',
    };
    expect(dispatchPlan({ 'ci.1': [ci] }, true, Date.parse('2026-12-02T01:00:00Z'))).toEqual([]);
    expect(dispatchPlan({ 'ci.1': [ci] }, true, Date.parse('2026-12-01T23:00:00Z'))).toEqual([
      'test',
    ]);
  });
  it('the security gate also needs the audit job', async () => {
    const { gatePlan } = await mod;
    const ci = { id: 11, head_sha: 'dfaa0f19aaaa' };
    const items = [{ id: 'gate.17', status: 'done', evidence: 'old' }];
    const jobs = [
      { name: 'Security (Semgrep)', conclusion: 'success' },
      { name: 'Secret scan (gitleaks)', conclusion: 'success' },
      { name: 'Types · boundaries · audit · SQL', conclusion: 'failure' },
    ];
    expect(gatePlan(items, ci, jobs)).toEqual([]);
  });
});

describe('pipeline follows the pushed head even when every wf item looks closed (02.12 root cause)', () => {
  it('repoOf survives the trailing newline git config prints, .git and ssh urls', async () => {
    const { repoOf } = await mod;
    expect(repoOf('https://github.com/mshumilindev/myfit\n')).toBe('mshumilindev/myfit');
    expect(repoOf('https://github.com/mshumilindev/myfit.git\n')).toBe('mshumilindev/myfit');
    expect(repoOf('git@github.com:mshumilindev/myfit.git')).toBe('mshumilindev/myfit');
    expect(repoOf('https://example.com/x/y')).toBe('');
  });
  it('pendingSteps lists a step whose run on the head is not proven in wf', async () => {
    const { pendingSteps } = await mod;
    const items = [
      { id: 'ci.1', status: 'done', evidence: 'CI run 5 success' },
      { id: 'deploy-test.1', status: 'done', evidence: 'run 1' },
    ];
    expect(
      pendingSteps(items, {
        'ci.1': [run(6, 'queued')],
        'deploy-test.1': [run(1, 'completed', 'success')],
      }),
    ).toEqual(['ci.1']);
    expect(pendingSteps(items, { 'ci.1': [run(5, 'completed', 'success')] })).toEqual([]);
  });
  it('a fresh pipeline-state with pending steps keeps the watchdog alive', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    // @ts-expect-error plain .mjs
    const { pipelinePending } = await import('../devflow/bin/wf-watchdog.mjs');
    const d = mkdtempSync(join(tmpdir(), 'pp-'));
    expect(pipelinePending(d)).toBe(0);
    writeFileSync(
      join(d, 'pipeline-state.json'),
      JSON.stringify({ at: Date.now(), pending: ['ci.1'] }),
    );
    expect(pipelinePending(d)).toBe(1);
    writeFileSync(
      join(d, 'pipeline-state.json'),
      JSON.stringify({ at: Date.now() - 3600000, pending: ['ci.1'] }),
    );
    expect(pipelinePending(d)).toBe(0);
  });
});

describe('a step closed on an older commit is reopened for the new push (wf refuses done -> doing)', () => {
  it('done + unproven + running run -> reopen, doing, note; the input is not mutated', async () => {
    const { plan } = await mod;
    const items = [{ id: 'ci.1', status: 'done', evidence: 'CI run 5 success' }];
    const ops = plan(items, { 'ci.1': [run(6, 'queued')] });
    expect(ops.map((o: { op: string }) => o.op)).toEqual(['reopen', 'doing', 'note']);
    expect(items[0].status).toBe('done');
  });
  it('done + unproven + red run -> reopen first too', async () => {
    const { plan } = await mod;
    const ops = plan([{ id: 'ci.1', status: 'done', evidence: 'run 5' }], {
      'ci.1': [run(6, 'completed', 'failure')],
    });
    expect(ops[0].op).toBe('reopen');
  });
});

describe('mutation testing is dispatched by the sync, and the card never says "say cpd" while the pipeline runs (02.12)', () => {
  const green = {
    id: 1,
    status: 'completed',
    conclusion: 'success',
    created_at: '2026-12-02T02:00:00Z',
  };
  it('mutationDispatch: only after green CI, inside the cpd window, once per head', async () => {
    const { mutationDispatch } = await mod;
    expect(mutationDispatch({ 'ci.1': [green] }, true, 0)).toBe(true);
    expect(mutationDispatch({ 'ci.1': [green] }, false, 0)).toBe(false);
    expect(mutationDispatch({ 'ci.1': [{ ...green, conclusion: 'failure' }] }, true, 0)).toBe(
      false,
    );
    expect(mutationDispatch({ 'ci.1': [green], 'gate.20': [{ id: 9 }] }, true, 0)).toBe(false);
    expect(mutationDispatch({ 'ci.1': [green] }, true, Date.parse('2026-12-02T03:00:00Z'))).toBe(
      false,
    );
  });
  it('markPipeline turns the cpd card into In progress while the pipeline is pending and cpd was said', async () => {
    // @ts-expect-error plain .mjs
    const { markPipeline } = await import('../devflow/bin/wf-snapshot.mjs');
    const mk = () => [{ task: 'T', next: { kind: 'cpd', stage: 'Quality gate', id: 'gate.20' } }];
    const raw = JSON.stringify({ at: 1000, task: 'T', pending: ['ci.1', 'gate.20'] });
    const t = mk();
    expect(markPipeline(t, raw, true, 2000)).toBe(1);
    expect(t[0].next.kind).toBe('doing');
    expect(t[0].next.label).toMatch(/Pipeline running: ci\.1, gate\.20/);
    expect(markPipeline(mk(), raw, false, 2000)).toBe(0); // cpd not said: the card stays
    expect(
      markPipeline(mk(), JSON.stringify({ at: 1000, task: 'T', pending: [] }), true, 2000),
    ).toBe(0);
    expect(markPipeline(mk(), raw, true, 1000 + 31 * 60000)).toBe(0); // stale file never sticks
  });
});

describe('a push moves the pipeline at once (02.12: the card hung on say-cpd for minutes)', () => {
  it('the follower runs wake after each delay, and pre-push starts it', async () => {
    // @ts-expect-error plain .mjs
    const { follow } = await import('../devflow/bin/wf-after-push.mjs');
    let n = 0;
    await follow([0, 0, 0], () => n++);
    expect(n).toBe(3);
    const { readFileSync } = await import('node:fs');
    expect(readFileSync('.githooks/pre-push', 'utf8')).toContain('wf-after-push.mjs');
  });
});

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
    expect(plan(items, { 'ci.1': [run(7, 'queued')] }).map((o: { op: string }) => o.op)).toEqual([
      'note',
    ]);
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
  it('a failed run blocks the step once with the run id; no run means no action', async () => {
    const { plan } = await mod;
    const bad = plan([{ id: 'gate.20', status: 'doing' }], {
      'gate.20': [run(3, 'completed', 'failure')],
    });
    expect(bad[0]).toMatchObject({ id: 'gate.20', op: 'block' });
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

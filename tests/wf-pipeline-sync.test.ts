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

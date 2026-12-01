import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs
import { canDoNow, planOf, qaUnfinished } from '../devflow/bin/wf-snapshot.mjs';
// @ts-expect-error plain .mjs
import { run } from '../devflow/bin/wf.mjs';
// @ts-expect-error plain .mjs
import { qaHoldingLine } from '../devflow/core/wf-core.mjs';

const it_ = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  status,
  text: `step ${id}`,
  stage: 'Development',
  ...extra,
});

describe('plan behind the In progress card (R.223)', () => {
  it('lists only steps the chat can do alone, in order, without duplicates', () => {
    const items = [
      it_('a', 'done'),
      it_('b', 'doing'),
      it_('c', 'todo'),
      it_('c', 'todo'),
      it_('d', 'todo', { locked: true }),
      it_('e', 'blocked'),
      it_('f', 'todo', { optional: true }),
      it_('x', 'todo', { stage: 'Deploy prod' }),
    ];
    const p = planOf(items);
    expect(p.steps.map((s: { id: string }) => s.id)).toEqual(['c']);
    expect(p.total).toBe(1);
  });
  it('re-proof steps join only when a local command can prove them, and a new scan never doubles them', () => {
    const items = [it_('gate.1', 'done'), it_('gate.5', 'done'), it_('u', 'todo')];
    const stale = new Set(['gate.1', 'gate.5']);
    const p = planOf(items, stale);
    // gate.5 needs the pushed commit (cpd): the chat cannot do it alone, so it stays out of the plan
    expect(p.steps.map((s: { id: string }) => s.id).sort()).toEqual(['gate.1', 'u']);
    expect(planOf(items, stale).total).toBe(2);
  });
  it('previews at most six steps but counts them all', () => {
    const items = Array.from({ length: 9 }, (_, k) => it_(`s${k}`, 'todo'));
    const p = planOf(items);
    expect(p.total).toBe(9);
    expect(p.steps).toHaveLength(6);
  });
});

describe('the run counter follows the plan (R.227)', () => {
  it('total = finished in the last hour + in progress + planned steps', { timeout: 60000 }, () => {
    // hermetic: a throwaway project with its own wf state (CI has no .claude/state of its own)
    const root = mkdtempSync(join(tmpdir(), 'wf-plan-'));
    const dir = join(root, '.claude', 'state');
    mkdirSync(dir, { recursive: true });
    run(['start', 'T-9', 'plan counter', '--no-branch'], { dir });
    run(['add', 'D1', '--text', 'first'], { dir });
    run(['add', 'D2', '--text', 'second'], { dir });
    run(['doing', 'D1'], { dir });
    const out = execFileSync(process.execPath, [resolve('devflow/bin/wf-snapshot.mjs')], {
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    });
    const task = JSON.parse(out).tasks[0];
    const doing = task.doing;
    expect(task.run.total).toBe(task.run.done + doing + task.run.plan.total);
  });
});

describe('the plan lists only what the chat can finish alone (R.230)', () => {
  it('UI steps that need the owner canvas boards stay out, and hold the tests and gates', () => {
    const items = [
      {
        id: 'qa.R.9',
        status: 'todo',
        text: 'Live QA of R.9: widget tile',
        stage: 'Development QA',
      },
      {
        id: 'qa.R.10',
        status: 'todo',
        text: 'Live QA of R.10: card counter',
        stage: 'Development QA',
      },
      { id: 'tests.1', status: 'todo', text: 'Run the tests', stage: 'Tests' },
    ];
    const p = planOf(items);
    expect(p.steps.map((s: { id: string }) => s.id)).toEqual(['qa.R.10']);
  });
  it('without a stuck UI step the tests join the plan', () => {
    const items = [{ id: 'tests.1', status: 'todo', text: 'Run the tests', stage: 'Tests' }];
    expect(planOf(items).total).toBe(1);
  });
});

describe('QA holds Tests and the Quality gate (owner 01.12)', () => {
  it('a QA step still to do keeps both stages out of the plan; a blocked one does not', () => {
    const items = [
      it_('qa.R.1', 'todo', { stage: 'Development QA' }),
      it_('tests.1', 'todo', { stage: 'Tests' }),
      it_('gate.1', 'todo', { stage: 'Quality gate' }),
      it_('u', 'todo'),
    ];
    expect(qaUnfinished(items)).toBe(true);
    expect(planOf(items).steps.map((s: { id: string }) => s.id)).toEqual(['u', 'qa.R.1']);
    const done = items.map((i) => (i.id === 'qa.R.1' ? { ...i, status: 'done' } : i));
    expect(qaUnfinished(done)).toBe(false);
    expect(planOf(done).steps.map((s: { id: string }) => s.id)).toEqual(['u']);
  });
  it('a QA step blocked on cpd does not hold them: nothing else can be done, so they come next', () => {
    const items = [
      it_('qa.R.1', 'blocked', { stage: 'Development QA' }),
      it_('tests.1', 'todo', { stage: 'Tests' }),
    ];
    expect(qaUnfinished(items)).toBe(false);
    expect(planOf(items).steps.map((s: { id: string }) => s.id)).toEqual(['tests.1']);
  });
  it('the real reducer lets work start while QA waits on a pushed build, even without the word cpd in the reason (R.238)', () => {
    const base = {
      qaPerItem: true,
      items: [
        { id: 'R.1', status: 'done', text: 'x', stage: 'Development', from: 'owner' },
        {
          id: 'qa.R.1',
          status: 'blocked',
          needs: 'cpd',
          reason: 'E8 needs a pixel PASS on the pushed widget build',
          text: 'qa',
          stage: 'Development QA',
          qaOf: 'R.1',
          armed: true,
        },
        { id: 'R.2', status: 'todo', text: 'y', stage: 'Development', from: 'owner' },
      ],
    };
    expect(qaHoldingLine(base as never).map((q: { id: string }) => q.id)).toEqual([]);
    const blockedNoWait = {
      ...base,
      items: base.items.map((i) => (i.id === 'qa.R.1' ? { ...i, reason: 'flaky' } : i)),
    };
    expect(qaHoldingLine(blockedNoWait as never).map((q: { id: string }) => q.id)).toEqual([
      'qa.R.1',
    ]);
  });
  it('asks the real reducer: an approval waiting for the owner stops every step, a refused order keeps it out (R.235)', () => {
    const waitingApproval = [it_('g', 'todo', { needsApproval: true }), it_('c', 'todo')];
    expect(planOf(waitingApproval).total).toBe(0);
    const order = [it_('u', 'todo'), it_('tests.1', 'todo', { stage: 'Tests' })];
    expect(canDoNow(order, 'u')).toBe(true);
    expect(canDoNow(order, 'tests.1')).toBe(false);
    expect(planOf(order).steps.map((s: { id: string }) => s.id)).toEqual(['u']);
  });
});

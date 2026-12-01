import { describe, expect, it } from 'vitest';
import { nextStepOf } from '../devflow/bin/wf-snapshot.mjs';

const mk =
  (cat: string) =>
  (id: string, status = 'todo') => ({
    id,
    text: `${cat}: ${id}`,
    status,
    kind: 'step',
    cat,
  });
const gate = mk('Quality gate');
const test = mk('Tests');
const ci = mk('CI');

describe('Quality gate: one prompt for all open gate steps', () => {
  it('offers promptAll naming every open gate when several are open', () => {
    const items = [gate('gate.1'), gate('gate.2'), gate('gate.3', 'done')];
    const n = nextStepOf('T-1', items, new Set(), items[0]);
    expect(n.promptAll).toContain('[wfp:stage:T-1]');
    expect(n.promptAll).toContain('gate.1, gate.2');
    expect(n.promptAll).not.toContain('gate.3');
    expect(n.labelAll).toBe('Run all 2 Quality gate steps');
  });
  it('offers nothing for a single open gate', () => {
    const items = [gate('gate.1'), gate('gate.3', 'done')];
    expect(nextStepOf('T-1', items, new Set(), items[0]).promptAll).toBeUndefined();
  });
  it('works for Tests too', () => {
    const items = [test('tests.1'), test('tests.2')];
    const n = nextStepOf('T-1', items, new Set(), items[0]);
    expect(n.promptAll).toContain('tests.1, tests.2');
    expect(n.labelAll).toBe('Run all 2 Tests steps');
  });
  it('a cpd stage keeps the full-cpd prompt and adds a step-by-step prompt', () => {
    const items = [ci('ci.1'), ci('ci.2')];
    const n = nextStepOf('T-1', items, new Set(), null);
    expect(n.kind).toBe('cpd');
    expect(n.prompt).toBe('cpd');
    expect(n.promptAll).toContain('ci.1, ci.2');
  });
});

describe('widget: the all-at-once tile is drawn in both the Full and the Bento view (R.221)', () => {
  it('renderBento and renderTasks both read nextPromptAll', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('devflow/native/ProgressWidget.swift', 'utf8');
    const bento = src.slice(src.indexOf('func renderBento('), src.indexOf('func renderTasks('));
    const full = src.slice(src.indexOf('func renderTasks('));
    expect(bento).toContain('c.nextPromptAll');
    expect(full).toContain('c.nextPromptAll');
    expect(full).toContain('Copy prompt (all)');
  });
});

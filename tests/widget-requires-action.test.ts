import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs
import { nextStepOf } from '../devflow/bin/wf-snapshot.mjs';

const swift = readFileSync('devflow/native/ProgressWidget.swift', 'utf8');

const item = (id: string, status: string, stage: string, extra: Record<string, unknown> = {}) => ({
  id,
  status,
  text: `step ${id}`,
  stage,
  ...extra,
});

describe('a step that cannot be done without an owner prompt is "Requires action", never "Next step" (R.238)', () => {
  it('the snapshot marks a push/deploy step as kind cpd (needs the owner word), not as work', () => {
    const items = [item('ci.1', 'todo', 'CI'), item('deploy.1', 'todo', 'Deploy test')];
    const next = nextStepOf('T-1', items, new Set(), items[0]);
    expect(next.kind).toBe('cpd');
    const work = [item('d.1', 'todo', 'Development')];
    expect(nextStepOf('T-1', work, new Set(), work[0]).kind).toBe('work');
  });

  it('the widget maps kind cpd to the Requires action state with its own color and glyph, in one place for pill and Full', () => {
    expect(swift).toMatch(
      /case "cpd": return \("action", "REQUIRES ACTION", "Requires action", kindColor\("action"\)\)/,
    );
    expect(swift).toMatch(/case "action": return darkTheme \? NSColor/); // its own color, distinct from ask/doing/next
    expect(swift).toMatch(/case "action":\n\s+\/\/ an arrow stepping into a bar/); // its own glyph in drawMiniGlyph
    // miniState and the Full step card both read stepStyle, so neither can show "Next step" for a cpd step
    expect(swift).toMatch(/let st = stepStyle\(c\.nextKind\)/);
    expect(swift).toMatch(/let ss = stepStyle\(nc\.0\)/);
  });

  it('the Dev Console and the branch row say it too, not "Next step"/"NEXT" for a cpd step', () => {
    const views = readFileSync('devflow/dashboard/ui/views.js', 'utf8');
    expect(views).toMatch(/n\.kind === 'cpd' \? 'Requires action' : 'Next step'/);
    expect(swift).toMatch(/caps\(kind == "cpd" \? "REQUIRES ACTION" : "NEXT"/);
  });

  it('outdated steps that only a pushed CI run can re-prove ("Needs cpd") are Requires action, not Next step with Copy prompt (R.239)', () => {
    const gate = (id: string, reason?: string) =>
      item(id, 'done', 'Quality gate', reason ? { reason } : {});
    const items = [
      gate('gate.5', 'HEAD abc is not pushed: no CI ran for it. Needs cpd'),
      gate('gate.7', 'HEAD abc is not pushed: no CI ran for it. Needs cpd'),
    ];
    const stale = new Set(['gate.5', 'gate.7']);
    const next = nextStepOf('T-1', items, stale, null);
    expect(next.kind).toBe('cpd');
    expect(next.id).toBe('gate.5');
    expect(next.prompt).toBe('cpd');
    // an outdated step that a local run can re-prove stays plain work
    const local = [gate('gate.1'), gate('gate.5', 'Needs cpd')];
    expect(nextStepOf('T-1', local, new Set(['gate.1']), null).kind).toBe('work');
    // a mix: the local one is done first, the cpd-only ones do not hide it
    expect(nextStepOf('T-1', local, new Set(['gate.1', 'gate.5']), null).kind).toBe('work');
  });

  it('a mixed stage offers its ordinary step first, even when the cpd-only step comes earlier in the list', () => {
    const items = [
      item('gate.5', 'done', 'Quality gate', { reason: 'Needs cpd' }),
      item('gate.6', 'done', 'Quality gate'),
    ];
    const next = nextStepOf('T-1', items, new Set(['gate.5', 'gate.6']), null);
    expect(next.kind).toBe('work');
    expect(next.id).toBe('gate.6');
  });
});

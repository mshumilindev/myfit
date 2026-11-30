import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain mjs module
import { STAGE_CANON } from '../devflow/core/wf-core.mjs';

const ROOT = resolve(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
const names = [...(STAGE_CANON as string[])];

/** Every surface that draws categories must know every stage, or an item silently vanishes there (the widget bug class). */
describe('stage lists stay in sync across core, snapshot, dashboard and widget', () => {
  it('the dashboard lists every canonical stage', () => {
    const src = read('devflow/dashboard/ui/views.js');
    for (const n of names) expect(src, `dashboard misses stage ${n}`).toContain(`'${n}'`);
  });
  it('the snapshot explains every canonical stage and treats downstream ones as downstream', () => {
    const src = read('devflow/bin/wf-snapshot.mjs');
    for (const n of names)
      expect(src, `snapshot misses ${n}`).toMatch(new RegExp(`'?${n}'?:\\s*'`));
    for (const n of ['Tests', 'Quality gate', 'CI', 'Deploy test', 'Deploy prod'])
      expect(src.match(/const DOWNSTREAM = new Set\(\[(.*?)\]\)/s)?.[1]).toContain(`'${n}'`);
  });
  it('the native widget orders every canonical stage (both lists)', () => {
    const src = read('devflow/native/ProgressWidget.swift');
    const lists = [...src.matchAll(/let (order|canon|always)[^=]*= ?\[?([^\n]*)\]/g)].map((m) => ({
      name: m[1],
      list: m[2],
    }));
    expect(lists.length).toBeGreaterThanOrEqual(2);
    for (const { name, list } of lists)
      for (const n of names.filter((x) => x !== 'Legal')) {
        // owner R.160: a plain "Development" category never appears (only "Development · <feature>"), so the
        // always-shown list deliberately leaves it out
        if (name === 'always' && n === 'Development') continue;
        expect(list, `widget list ${name} misses ${n}`).toContain(`"${n}"`);
      }
  });
});

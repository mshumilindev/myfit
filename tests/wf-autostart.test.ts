import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain mjs module
import { run } from '../devflow/bin/wf.mjs';

describe('wf always keeps one item in progress', () => {
  it('adding an item or asking for status starts the next step when nothing is doing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-auto-'));
    expect(run(['start', 'SPO-1', 'demo'], { dir }).code).toBe(0);
    expect(run(['add', 'X.1', '--text', 'first thing'], { dir }).code).toBe(0);
    const doing = () =>
      JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8')).items.filter(
        (i: { status: string }) => i.status === 'doing',
      );
    expect(doing().length).toBeLessThanOrEqual(1);
    run(['status'], { dir });
    expect(doing().length).toBe(1);
  });
});

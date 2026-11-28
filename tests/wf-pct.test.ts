import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain mjs module
import { run } from '../devflow/bin/wf.mjs';

describe('wf note --pct drives the live bar of the In progress card', () => {
  it('stores a clamped 0-100 progress on the step', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-pct-'));
    run(['start', 'SPO-1', 'demo'], { dir });
    run(['add', 'X.1', '--text', 'thing'], { dir });
    run(['doing', 'X.1'], { dir });
    expect(run(['note', 'X.1', 'half way', '--pct', '50'], { dir }).code).toBe(0);
    run(['note', 'X.1', 'over', '--pct', '250'], { dir });
    const item = JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8')).items.find(
      (i: { id: string }) => i.id === 'X.1',
    );
    expect(item.pct).toBe(100);
  });
});

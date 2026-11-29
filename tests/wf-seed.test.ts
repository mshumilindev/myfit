import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain mjs module
import { PIPELINE_SEED, run, seedPipeline } from '../devflow/bin/wf.mjs';

describe('wf seeds the downstream stages (SPO-639 S.4)', () => {
  it('every started task shows Tests, Quality gate, CI, Deploy test and Deploy prod, once', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-seed-'));
    expect(run(['start', 'SPO-1', 'demo'], { dir }).code).toBe(0);
    seedPipeline(dir);
    seedPipeline(dir); // idempotent
    const items = JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8')).items;
    expect(items.map((i: { id: string }) => i.id)).toEqual(
      PIPELINE_SEED.map((s: string[]) => s[0]),
    );
    expect([...new Set(items.map((i: { stage: string }) => i.stage))]).toEqual([
      // owner rule 28.11.2026: a Design QA pixel loop is seeded for every task
      'Design QA',
      // owner rule 29.11: Development QA on the live app is seeded for every task
      'Development QA',
      'Tests',
      'Quality gate',
      'CI',
      'Deploy test',
      'Deploy prod',
    ]);
    expect(items.filter((i: { stage: string }) => i.stage === 'Quality gate').length).toBe(20);
  });
});

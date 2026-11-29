/** One progress number everywhere: the console uses the same formula as `wf status` and the widget (owner 29.11). */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error untyped ESM
import { collect } from '../devflow/dashboard/server/collector.mjs';

describe('console progress formula', () => {
  it('leaves out a waiting locked step and a hidden optional step, and counts a skipped n/a step as finished', () => {
    const root = mkdtempSync(join(tmpdir(), 'dash-prog-'));
    mkdirSync(join(root, '.claude/state'), { recursive: true });
    writeFileSync(
      join(root, '.claude/state/wf.json'),
      JSON.stringify({
        task: { id: 'SPO-9' },
        items: [
          { id: 'a', status: 'done' },
          { id: 'b', status: 'skipped', na: true },
          { id: 'c', status: 'todo' },
          { id: 'L.1', status: 'todo', locked: true },
          { id: 'o', status: 'todo', optional: true },
        ],
      }),
    );
    const snap = collect({ root, git: () => '', now: 1 });
    const t = snap.tasks.find((x: { id: string }) => x.id === 'SPO-9');
    expect(t.plan).toMatchObject({ total: 3, done: 2, pct: 67 });
  });
});

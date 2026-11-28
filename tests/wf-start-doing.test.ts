/** The owner's message becomes an R.n item and starts in progress, so the widget pulses before work begins. */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('context hook starts the request', () => {
  it('adds R.1 and marks it doing when nothing else is in progress', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-doing-'));
    const state = { task: { id: 'T-1', title: 'x', ts: 1 }, items: [], stall: 0, parked: [] };
    writeFileSync(join(dir, 'wf.json'), JSON.stringify(state));
    const r = spawnSync('node', ['devflow/bin/wf-context-hook.mjs'], {
      input: JSON.stringify({ prompt: 'please add a pulsing square' }),
      env: { ...process.env, WF_STATE_DIR: dir, WF_PUBLISH: '0' },
      encoding: 'utf8',
      timeout: 20000,
    });
    expect(r.status).toBe(0);
    const after = JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8'));
    expect(after.items.find((i: { id: string }) => i.id === 'R.1')?.status).toBe('doing');
  });

  it('PostToolUse starts the next open item when nothing is in progress', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-doing-'));
    const state = {
      task: { id: 'T-1', title: 'x', ts: 1 },
      items: [{ id: 'A.1', text: 'a', kind: 'step', status: 'todo' }],
      stall: 0,
      parked: [],
    };
    writeFileSync(join(dir, 'wf.json'), JSON.stringify(state));
    const r = spawnSync('node', ['devflow/bin/wf-intake-hook.mjs'], {
      input: JSON.stringify({ hook_event_name: 'PostToolUse' }),
      env: { ...process.env, WF_STATE_DIR: dir, WF_PUBLISH: '0' },
      encoding: 'utf8',
      timeout: 20000,
    });
    expect(r.status).toBe(0);
    const after = JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8'));
    expect(after.items[0].status).toBe('doing');
  });

  it('reminds to close the item right after a commit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-doing-'));
    const state = {
      task: { id: 'T-1', title: 'x', ts: 1 },
      items: [{ id: 'A.1', text: 'a', kind: 'step', status: 'doing' }],
      stall: 0,
      parked: [],
    };
    writeFileSync(join(dir, 'wf.json'), JSON.stringify(state));
    const r = spawnSync('node', ['devflow/bin/wf-intake-hook.mjs'], {
      input: JSON.stringify({
        hook_event_name: 'PostToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'git commit -m x' },
      }),
      env: { ...process.env, WF_STATE_DIR: dir, WF_PUBLISH: '0' },
      encoding: 'utf8',
      timeout: 20000,
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('wf.mjs done');
    expect(r.stdout).toContain('A.1');
  });
});

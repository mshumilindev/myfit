/* eslint-disable @typescript-eslint/no-explicit-any -- untyped wf CLI state */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const CLI = join(__dirname, '..', 'devflow', 'bin', 'wf.mjs');

/** A throwaway project: the real wf CLI runs against it, exactly as in a chat. */
function project() {
  const dir = mkdtempSync(join(tmpdir(), 'wf-e2e-'));
  mkdirSync(join(dir, '.claude', 'state'), { recursive: true });
  const env = {
    ...process.env,
    CLAUDE_PROJECT_DIR: dir,
    VITEST: '',
    WF_NO_WATCHDOG: '1',
    WF_PUBLISH: '0',
  };
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env, encoding: 'utf8' });
  const state = (): any =>
    JSON.parse(readFileSync(join(dir, '.claude', 'state', 'wf.json'), 'utf8'));
  run('start', 'E-1', 'e2e', '--no-branch', '--summary', 'e2e scenarios');
  return { run, state };
}

describe('wf e2e scenarios (real CLI)', () => {
  it('every new development and design item gets its QA square at once', () => {
    const { run, state } = project();
    run('add', 'X.1', '--text', 'dev item');
    run('add', 'D.1', '--text', 'design item', '--stage', 'Design');
    const ids = state().items.map((i: any) => i.id);
    expect(ids).toContain('qa.X.1');
    expect(ids).toContain('dq.D.1');
  });

  it('a QA square can never be skipped or marked not needed', () => {
    const { run, state } = project();
    run('add', 'X.2', '--text', 'dev item');
    const r = run('skip', 'qa.X.2', '--reason', 'nope');
    const n = run('na', 'qa.X.2');
    expect(`${r.stderr}${r.stdout}`).toMatch(/never skipped/);
    expect(`${n.stderr}${n.stdout}`).toMatch(/never skipped/);
    expect(state().items.find((i: any) => i.id === 'qa.X.2').status).toBe('todo');
  });

  it('a junk item can be dropped and disappears', () => {
    const { run, state } = project();
    run('add', 'X.3', '--text', 'dev item');
    expect(state().items.some((i: any) => i.id === 'X.3')).toBe(true);
    const d = run('drop', 'X.3');
    expect(d.status).toBe(0);
    expect(state().items.some((i: any) => i.id === 'X.3')).toBe(false);
  });
});

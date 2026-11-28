import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM without types
import { applyInit, planInit, repoFromRemote } from '../devflow/core/init.mjs';

const exec = (out: string) => () => ({ ok: out !== '', out });
const defaults = {
  stateDir: 's',
  mirrorDir: '.m/mirror',
  wfCli: 'scripts/wf.mjs',
  taskPattern: '^T-\\d+$',
};
const plan = (root: string, remote: string) => planInit({ root, exec: exec(remote), defaults });

describe('devflow init', () => {
  it('reads owner/repo from https and ssh remotes', () => {
    expect(repoFromRemote('https://github.com/a/b.git')).toBe('a/b');
    expect(repoFromRemote('git@github.com:a/b')).toBe('a/b');
    expect(repoFromRemote('')).toBe('');
  });

  it('creates config, wf shim and gitignore lines in a bare project, and a second run changes nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'init-'));
    const done = applyInit(plan(root, 'git@github.com:acme/shop.git'));
    expect(done.map((a: { kind: string }) => a.kind)).toEqual(['create', 'create', 'append']);
    const cfg = JSON.parse(readFileSync(join(root, 'devflow', 'devflow.config.json'), 'utf8'));
    expect(cfg.repo).toBe('acme/shop');
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toContain('s/');
    expect(applyInit(plan(root, 'git@github.com:acme/shop.git'))).toEqual([]);
  });

  it('never overwrites an existing config or wf command', () => {
    const root = mkdtempSync(join(tmpdir(), 'init-'));
    applyInit(plan(root, ''));
    const cfgPath = join(root, 'devflow', 'devflow.config.json');
    writeFileSync(cfgPath, '{"mine":true}');
    applyInit(plan(root, ''));
    expect(readFileSync(cfgPath, 'utf8')).toBe('{"mine":true}');
    expect(existsSync(join(root, 'scripts', 'wf.mjs'))).toBe(true);
  });
});

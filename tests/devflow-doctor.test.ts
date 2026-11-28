import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM without types
import { render, runChecks } from '../devflow/core/doctor.mjs';

function project(cfg: object | null) {
  const root = mkdtempSync(join(tmpdir(), 'doc-'));
  mkdirSync(join(root, 'devflow'));
  if (cfg) writeFileSync(join(root, 'devflow', 'devflow.config.json'), JSON.stringify(cfg));
  mkdirSync(join(root, 'scripts'));
  writeFileSync(join(root, 'scripts', 'wf.mjs'), '');
  return root;
}
const good = {
  repo: 'a/b',
  brand: 'B',
  taskPattern: '^T-\\d+$',
  stateDir: 's',
  wfCli: 'scripts/wf.mjs',
  publish: { branch: 'wf-state' },
};
const exec = (map: Record<string, { ok: boolean; out: string }>) => (c: string, a: string[]) =>
  map[
    `${c} ${a
      .filter((x) => x !== '-C')
      .slice(1)
      .join(' ')}`
  ] ??
  map[c] ?? { ok: false, out: '' };
type Row = { name: string; level: string; detail: string; fix: string };
const by = (rows: Row[], name: string) => rows.find((r) => r.name === name);

describe('devflow doctor', () => {
  it('fails with a fix when the config is missing, and the exit decision is derivable from levels', () => {
    const rows: Row[] = runChecks({
      root: project(null),
      exec: exec({}),
      platform: 'linux',
      env: {},
    });
    expect(by(rows, 'config')).toMatchObject({ level: 'fail' });
    expect(by(rows, 'config')?.fix).toContain('devflow init');
    expect(render(rows)).toContain('problem(s)');
  });

  it('reports ok for a healthy project and warns on a placeholder repo', () => {
    const e = exec({
      'git rev-parse --git-dir': { ok: true, out: '.git' },
      'git remote get-url origin': { ok: true, out: 'https://github.com/a/b' },
      'git ls-remote --heads origin wf-state': { ok: true, out: 'abc refs/heads/wf-state' },
      'git rev-parse --abbrev-ref HEAD': { ok: true, out: 'work/T-1-x' },
      gh: { ok: true, out: '' },
    });
    const rows: Row[] = runChecks({ root: project(good), exec: e, platform: 'linux', env: {} });
    expect(rows.every((r) => r.level === 'ok')).toBe(true);
    const ph: Row[] = runChecks({
      root: project({ ...good, repo: 'owner/repo' }),
      exec: e,
      platform: 'linux',
      env: {},
    });
    expect(by(ph, 'config')?.level).toBe('warn');
  });

  it('flags unpushed commits on main, a failing widget build, and a missing swiftc on macOS', () => {
    const e = exec({
      'git rev-parse --git-dir': { ok: true, out: '.git' },
      'git remote get-url origin': { ok: true, out: 'https://github.com/a/b' },
      'git rev-parse --abbrev-ref HEAD': { ok: true, out: 'main' },
      'git rev-list --count @{u}..HEAD': { ok: true, out: '3' },
      'git show origin/wf-state:widget/BUILD-ERROR.txt': {
        ok: true,
        out: 'x.swift:1: error: boom',
      },
    });
    const rows: Row[] = runChecks({
      root: project(good),
      exec: e,
      platform: 'darwin',
      home: mkdtempSync(join(tmpdir(), 'h-')),
      env: { GH_TOKEN: 't' },
    });
    expect(by(rows, 'branch')?.level).toBe('warn');
    expect(by(rows, 'widget build')?.level).toBe('fail');
    expect(by(rows, 'swiftc')?.fix).toContain('xcode-select');
    expect(by(rows, 'github auth')?.level).toBe('ok');
  });
});

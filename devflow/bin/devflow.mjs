#!/usr/bin/env node
/** devflow CLI. `devflow init` writes a starter devflow.config.json for the current project (never overwrites). */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import process from 'node:process';
import { render, runChecks } from '../core/doctor.mjs';

const cmd = process.argv[2];
if (cmd === 'init') {
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
  const dir = join(root, 'devflow');
  const file = join(dir, 'devflow.config.json');
  if (existsSync(file)) {
    process.stdout.write(`devflow.config.json already exists: ${file}\n`);
  } else {
    mkdirSync(dir, { recursive: true });
    const config = {
      taskPattern: '^[A-Z]+-\\d+$',
      stateDir: '.claude/state',
      mirrorDir: '.devflow/mirror',
      wfCli: 'scripts/wf.mjs',
      barCli: 'scripts/wf-bar.mjs',
      docsDirs: ['docs/specs', 'docs/plans'],
      dashboardPort: 5174,
      brand: 'PROJECT',
      repo: 'owner/repo',
      rulesDir: '.claude/rules',
      dashRoot: 'devflow/dashboard',
      publish: { branch: 'wf-state', dir: 'wf', minIntervalMs: 3000 },
      dashboardUrl: 'http://localhost:5174',
    };
    writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
    process.stdout.write(
      `Wrote ${file}. Edit repo, taskPattern and brand, then install the plugin.\n`,
    );
  }
} else if (cmd === 'doctor') {
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
  const exec = (c, a) => {
    const r = spawnSync(c, a, { encoding: 'utf8' });
    return { ok: r.status === 0, out: `${r.stdout ?? ''}`.trim() };
  };
  const results = runChecks({ root, exec, home: homedir() });
  process.stdout.write(`${render(results)}\n`);
  process.exitCode = results.some((r) => r.level === 'fail') ? 1 : 0;
} else {
  process.stdout.write('usage: devflow init | doctor\n');
  process.exitCode = cmd ? 1 : 0;
}

#!/usr/bin/env node
/** devflow CLI. `devflow init` writes a starter devflow.config.json for the current project (never overwrites). */
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import process from 'node:process';
import { render, runChecks } from '../core/doctor.mjs';
import { applyInit, planInit } from '../core/init.mjs';

const cmd = process.argv[2];
if (cmd === 'init') {
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
  const exec = (c, a) => {
    const r = spawnSync(c, a, { encoding: 'utf8' });
    return { ok: r.status === 0, out: `${r.stdout ?? ''}`.trim() };
  };
  const defaults = {
    taskPattern: '^[A-Z]+-\\d+$',
    stateDir: '.claude/state',
    mirrorDir: '.devflow/mirror',
    wfCli: 'scripts/wf.mjs',
    barCli: 'scripts/wf-bar.mjs',
    docsDirs: ['docs/specs', 'docs/plans'],
    dashboardPort: 5174,
    rulesDir: '.claude/rules',
    dashRoot: 'devflow/dashboard',
    publish: { branch: 'wf-state', dir: 'wf', minIntervalMs: 3000 },
    dashboardUrl: 'http://localhost:5174',
  };
  const plan = planInit({ root, exec, defaults });
  const dry = process.argv.includes('--dry-run');
  const done = dry ? [] : applyInit(plan);
  for (const a of plan) {
    const did = done.includes(a);
    process.stdout.write(
      `${dry ? 'would ' : did ? 'did   ' : 'skip  '}${a.kind.padEnd(6)} ${a.path}  (${a.note})\n`,
    );
  }
  process.stdout.write(
    '\nNext: install the plugin, then run `devflow doctor`. Existing files were left untouched.\n',
  );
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
  process.stdout.write('usage: devflow init [--dry-run] | doctor\n');
  process.exitCode = cmd ? 1 : 0;
}

#!/usr/bin/env node
/**
 * wf recheck: re-proves outdated local quality-gate steps by running their real commands and closing each with the
 * command and its result as evidence. Steps that only a pushed commit can prove (CI, deploys, CI-only gates) are never
 * closed here: they stay waiting for the owner's cpd. Usage: node devflow/bin/wf-recheck.mjs [--only gate.1,gate.2]
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { staleItems } from '../core/wf-core.mjs';

const ROOT = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const HEAP = { ...process.env, NODE_OPTIONS: '--max-old-space-size=6000' };

/** Local commands that prove a gate step on the current working tree. */
export const LOCAL_GATES = {
  'gate.1': ['npx', 'eslint', '.'],
  'gate.2': ['npx', 'prettier', '--check', '.'],
  'gate.3': ['npm', 'run', 'typecheck'],
  'gate.6': ['npm', 'run', 'coverage:guard'],
  'gate.8': ['node', 'scripts/stylelint-ratchet.mjs'],
  'gate.9': [
    'npx',
    'depcruise',
    'client/src',
    '--config',
    '.dependency-cruiser.cjs',
    '--ignore-known',
    '.dependency-cruiser-known-violations.json',
  ],
  'gate.11': ['npm', 'run', 'i18n:check'],
  'gate.12': ['npm', 'run', 'deadcode'],
};

export function recheck(argv = process.argv) {
  const argOnly = argv.indexOf('--only');
  const only = argOnly > 0 ? String(argv[argOnly + 1]).split(',') : null;
  const state = JSON.parse(readFileSync(join(ROOT, '.claude', 'state', 'wf.json'), 'utf8'));
  const stale = new Set(staleItems(state).map((i) => i.id));
  const wf = (args) =>
    spawnSync('node', ['scripts/wf.mjs', ...args], { cwd: ROOT, encoding: 'utf8' });

  for (const [id, cmd] of Object.entries(LOCAL_GATES)) {
    if (only && !only.includes(id)) continue;
    if (!stale.has(id)) continue;
    const r = spawnSync(cmd[0], cmd.slice(1), { cwd: ROOT, encoding: 'utf8', env: HEAP });
    const line = `${cmd.join(' ')} -> exit ${r.status}`;
    if (r.status === 0) {
      wf([
        'done',
        id,
        '--evidence',
        `wf recheck ${new Date().toISOString().slice(0, 16)}: ${line}`,
      ]);
      process.stdout.write(`${id}: PASS (${line})\n`);
    } else {
      process.stdout.write(`${id}: FAIL (${line}), left open\n`);
      process.exitCode = 1;
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) recheck();

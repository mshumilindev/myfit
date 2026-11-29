#!/usr/bin/env node
/**
 * wf recheck: keeps every outdated step current by running its real command and closing it with the command and its
 * result as evidence. One command proves every step that names it, and runs once. Steps that only a pushed commit can
 * prove (CI, deploys, CI-only gates) are never closed here: they stay waiting for the owner's cpd. Historic facts
 * (an earlier CI run, a review document) are carried over with a stated reason, never re-run.
 * Usage: node devflow/bin/wf-recheck.mjs [--only gate.1,gate.2]
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { staleItems } from '../core/wf-core.mjs';

const ROOT = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const HEAP = { ...process.env, NODE_OPTIONS: '--max-old-space-size=6000' };

const WF_TESTS = [
  'npx',
  'vitest',
  'run',
  'tests/wf*.test.ts',
  'tests/devflow*.test.ts',
  'tests/dev-dashboard*.test.ts',
  '--reporter=dot',
];

/** Commands and the steps each one proves on the current working tree. */
export const GROUPS = [
  { ids: ['gate.1'], cmd: ['npx', 'eslint', '.'] },
  { ids: ['gate.2'], cmd: ['npx', 'prettier', '--check', '.'] },
  { ids: ['gate.3'], cmd: ['npm', 'run', 'typecheck'] },
  { ids: ['gate.6'], cmd: ['npm', 'run', 'coverage:guard'] },
  { ids: ['gate.8'], cmd: ['node', 'scripts/stylelint-ratchet.mjs'] },
  {
    ids: ['gate.9'],
    cmd: [
      'npx',
      'depcruise',
      'client/src',
      '--config',
      '.dependency-cruiser.cjs',
      '--ignore-known',
      '.dependency-cruiser-known-violations.json',
    ],
  },
  { ids: ['gate.11'], cmd: ['npm', 'run', 'i18n:check'] },
  { ids: ['gate.12'], cmd: ['npm', 'run', 'deadcode'] },
  { ids: ['A.1', 'W13', 'W25', 'tests.1'], cmd: WF_TESTS },
  {
    ids: ['W2', 'W3'],
    cmd: [
      'npx',
      'vitest',
      'run',
      'tests/bundle-budget.test.ts',
      'tests/lighthouse-budget.test.ts',
      'tests/synthetic-stand.test.ts',
      '--reporter=dot',
    ],
  },
  { ids: ['W10'], cmd: ['npx', 'vitest', 'run', 'tests/release-notes.test.ts', '--reporter=dot'] },
  { ids: ['D', 'gate.4', 'gate.10'], cmd: ['npx', 'vitest', 'run', '--reporter=dot'] },
];

/** Facts about an earlier CI run, deploy or review document: still true, never re-run. */
export const HISTORIC = ['F', 'D2', 'F2', 'G5', 'W1', 'W5', 'C.1', 'C.2', 'C.3', 'CPD.1', 'G.1'];
/** Local gates that exist only in CI and need a pushed commit. */
export const CI_ONLY = [
  'gate.5',
  'gate.7',
  'gate.13',
  'gate.14',
  'gate.15',
  'gate.16',
  'gate.17',
  'gate.18',
  'gate.19',
];

export function recheck(argv = process.argv) {
  const argOnly = argv.indexOf('--only');
  const only = argOnly > 0 ? String(argv[argOnly + 1]).split(',') : null;
  const state = JSON.parse(readFileSync(join(ROOT, '.claude', 'state', 'wf.json'), 'utf8'));
  const stale = new Set(staleItems(state).map((i) => i.id));
  const wf = (args) =>
    spawnSync('node', ['scripts/wf.mjs', ...args], { cwd: ROOT, encoding: 'utf8' });
  const stamp = new Date().toISOString().slice(0, 16);

  for (const id of HISTORIC) {
    if (!stale.has(id) || (only && !only.includes(id))) continue;
    wf([
      'reuse',
      id,
      '--reason',
      'historic fact for its own run or document; later changes do not alter it',
    ]);
    process.stdout.write(`${id}: carried over (historic)\n`);
  }
  for (const g of GROUPS) {
    const ids = g.ids.filter((id) => stale.has(id) && (!only || only.includes(id)));
    if (!ids.length) continue;
    const r = spawnSync(g.cmd[0], g.cmd.slice(1), { cwd: ROOT, encoding: 'utf8', env: HEAP });
    const line = `${g.cmd.join(' ')} -> exit ${r.status}`;
    for (const id of ids) {
      if (r.status === 0) {
        wf(['done', id, '--evidence', `wf recheck ${stamp}: ${line}`]);
        process.stdout.write(`${id}: PASS (${line})\n`);
      } else {
        process.stdout.write(`${id}: FAIL (${line}), left open\n`);
        process.exitCode = 1;
      }
    }
  }
  for (const id of CI_ONLY)
    if (stale.has(id)) process.stdout.write(`${id}: needs a pushed commit (cpd)\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) recheck();

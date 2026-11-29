// Local gates and what each proves. Kept free of side effects and imports so wf-snapshot, the watchdog and wf-recheck
// can all read it without an import cycle (wf-recheck awaits wf.mjs, which loads the snapshot).
import { join } from 'node:path';
const SRC = ['*.ts', '*.tsx', '*.js', '*.mjs', '*.cjs', '*.json'];
const TOOLING = ['package.json', 'package-lock.json', 'tsconfig*.json', '*.config.*'];
const ESLINT_CACHE = join('.claude', 'state', '.eslintcache');
const PRETTIER_CACHE = join('.claude', 'state', '.prettiercache');

/** Test ids one full vitest run proves (each is "the suite passes" for its own stage). */
// W2/W3/W10 (CI and deploy steps) are proven only by a real cpd run, so one vitest run never covers them
export const TEST_IDS = ['A.1', 'W13', 'W25', 'tests.1', 'D', 'gate.4', 'gate.10'];

/**
 * Checks, the steps each proves, the files it reads (git pathspecs; empty = every tracked file) and how heavy it is.
 * `heavy` checks never run next to each other (memory), `light` ones run in parallel.
 */
export const GROUPS = [
  {
    key: 'eslint',
    ids: ['gate.1'],
    cmd: ['npx', 'eslint', '--cache', '--cache-location', ESLINT_CACHE, '.'],
    paths: [...SRC, ...TOOLING, '.eslintrc*', '.eslintignore'],
  },
  {
    key: 'prettier',
    ids: ['gate.2'],
    cmd: ['npx', 'prettier', '--check', '--cache', '--cache-location', PRETTIER_CACHE, '.'],
    paths: [],
  },
  {
    key: 'typecheck',
    ids: ['gate.3'],
    cmd: ['npm', 'run', 'typecheck'],
    paths: [
      'client',
      'desktop',
      'devflow/dashboard',
      'tsconfig*.json',
      'package.json',
      'package-lock.json',
    ],
    heavy: true,
  },
  {
    key: 'coverage-guard',
    ids: ['gate.6'],
    cmd: ['npm', 'run', 'coverage:guard'],
    paths: ['scripts', '*.config.*', 'client/vitest.config.ts', 'package.json'],
  },
  {
    key: 'stylelint',
    ids: ['gate.8'],
    cmd: ['node', 'scripts/stylelint-ratchet.mjs'],
    paths: [
      '*.css',
      'scripts/stylelint-ratchet.mjs',
      '.stylelintrc*',
      'stylelint*',
      'package.json',
    ],
  },
  {
    key: 'depcruise',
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
    paths: ['client/src', '.dependency-cruiser*'],
  },
  {
    key: 'i18n',
    ids: ['gate.11'],
    cmd: ['npm', 'run', 'i18n:check'],
    paths: ['client/src/i18n', 'scripts/check-i18n.mjs'],
  },
  {
    key: 'deadcode',
    ids: ['gate.12'],
    cmd: ['npm', 'run', 'deadcode'],
    paths: ['client/src', 'scripts/unused-exports.mjs'],
  },
  {
    key: 'vitest',
    ids: TEST_IDS,
    cmd: ['npx', 'vitest', 'run', '--reporter=dot'],
    paths: [':!docs', ':!brand', ':!*.md', ':!*.png', ':!*.webp', ':!*.svg', ':!*.woff2'],
    heavy: true,
    incremental: true,
  },
];

/** Facts about an earlier CI run, deploy or review document: still true, never re-run. */
// CI and deploy steps are never historic (owner 29.11): a green deploy of an older commit says nothing about the code
// written since, so they are reopened to wait for a real cpd instead of being carried over as done.
export const HISTORIC = ['F', 'F2', 'W1', 'G.1'];
/** Ids a local command here can prove again (the Re-run button and the watchdog go through recheck only for these). */
export const LOCAL_PROOF = new Set([...GROUPS.flatMap((g) => g.ids), ...HISTORIC]);

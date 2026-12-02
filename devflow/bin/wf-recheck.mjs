#!/usr/bin/env node
/**
 * wf recheck: keeps every outdated step current by proving it with its real command, in seconds.
 *
 * How it stays fast:
 *  - every check has an input scope (git pathspecs); the content hash of those files is the cache key. Same hash as the
 *    last passing run means the proof still holds, and the step closes at once with that run as its evidence;
 *  - a check that must run runs only where it can be incremental (eslint/prettier caches, vitest on the files that
 *    changed since the last pass, plus the repository-scanning guard tests);
 *  - independent checks run in parallel (light ones together, the two heavy ones — typecheck, vitest — one at a time);
 *  - steps close in-process (no process per step), and the result is published once at the end.
 * Steps that only a pushed commit can prove (CI, deploys, CI-only gates) are never closed here: they wait for cpd.
 * Historic facts (an earlier CI run, a review document) are carried over with a stated reason, never re-run.
 * Usage: node devflow/bin/wf-recheck.mjs [--only gate.1,gate.2] [--full] [--cached]
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  linkSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import {
  STAGE_CANON,
  guessStage,
  openDevelopment,
  qaHoldingLine,
  stageBaseOf,
  stageNameOf,
  reproveItems,
} from '../core/wf-core.mjs';

const ROOT = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const STATE_DIR = join(ROOT, '.claude', 'state');
const CACHE_FILE = join(STATE_DIR, 'recheck-cache.json');
const HEAP = { ...process.env, NODE_OPTIONS: '--max-old-space-size=6000' };

import { GROUPS, HISTORIC, LOCAL_PROOF } from '../core/wf-gates.mjs';
export { GROUPS, HISTORIC, LOCAL_PROOF };
/** Stage names a pushed commit alone can prove. */
export const CPD_STAGES = ['CI', 'Deploy test', 'Deploy prod'];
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

/** Files whose change can alter any test: the incremental run falls back to the whole suite. */
export const FULL_RUN_RE =
  /(^|\/)(package(-lock)?\.json|tsconfig[^/]*\.json|vite[^/]*\.config\.[mc]?[jt]s|vitest[^/]*\.config\.[mc]?[jt]s|tests\/setup\.[jt]s)$/;
/** Tests that scan the repository instead of importing code: they always run in an incremental pass. */
export const SCANNING_TEST_RE = /guard|contract|ratchet|hygiene|parity|registry|budget|stand/i;

function git(args, input) {
  return spawnSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    input,
    maxBuffer: 256 * 1024 * 1024,
  });
}

/** `{ path: blobHash }` of every tracked or untracked-not-ignored file in the scope (deleted files left out). */
export function scopeManifest(paths) {
  const list = git([
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
    '--',
    ...(paths.length ? paths : ['.']),
  ]).stdout.split('\0');
  const files = [...new Set(list.filter(Boolean))].filter((f) => existsSync(join(ROOT, f)));
  if (!files.length) return {};
  const hashes = git(['hash-object', '--stdin-paths'], `${files.join('\n')}\n`)
    .stdout.trim()
    .split('\n');
  const out = {};
  files.forEach((f, i) => {
    out[f] = hashes[i];
  });
  return out;
}

export function manifestHash(manifest) {
  const h = createHash('sha1');
  for (const k of Object.keys(manifest).sort()) h.update(`${k}\0${manifest[k]}\n`);
  return h.digest('hex');
}

/** Paths whose content differs between two manifests (added, removed or changed). */
export function changedPaths(before, after) {
  const out = [];
  for (const k of Object.keys(after)) if (before[k] !== after[k]) out.push(k);
  for (const k of Object.keys(before)) if (!(k in after)) out.push(k);
  return out;
}

/** The vitest command for a pass: only what changed since the last passing run, or everything when it cannot be told. */
export function vitestPlan(changed, base = ['npx', 'vitest', 'run', '--reporter=dot']) {
  if (!changed) return { cmd: base, scope: 'full suite' };
  const touched = changed.filter((f) => /\.(m?[jt]sx?|cjs|json|css)$/.test(f));
  if (!touched.length) return { cmd: null, scope: 'no source file changed' };
  if (touched.some((f) => FULL_RUN_RE.test(f)))
    return { cmd: base, scope: 'full suite (config changed)' };
  const own = touched.filter((f) => /^tests\/.+\.test\.[jt]sx?$/.test(f));
  const rest = touched.filter((f) => !own.includes(f));
  const cmd = ['npx', 'vitest', 'related', '--run', '--reporter=dot', ...rest, ...own];
  return { cmd, scope: `${touched.length} changed file(s) + scanning guards`, scanning: true };
}

function loadCache() {
  try {
    return JSON.parse(readFileSync(CACHE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveCache(cache) {
  mkdirSync(STATE_DIR, { recursive: true });
  const tmp = `${CACHE_FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(cache));
  renameSync(tmp, CACHE_FILE);
}

const MARKER = join(STATE_DIR, 'recheck-running.json');

/** Tells the widget which squares are being proven right now (it animates them); removed when the run ends. */
function setMarker(ids, task = '') {
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(MARKER, JSON.stringify({ pid: process.pid, at: Date.now(), ids, task }));
  } catch {
    /* best-effort */
  }
}
const LOCK = join(STATE_DIR, 'recheck.lock');

/** A pid that is alive (EPERM = alive, owned by someone else). */
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
}
/**
 * One recheck at a time: two runs would race on the cache, the proofs and the widget marker.
 * Atomic (R.259): the lock is created with O_EXCL; a dead owner's lock is renamed away first (only one renamer wins), then created.
 */
function takeLock() {
  mkdirSync(STATE_DIR, { recursive: true });
  const create = () => {
    try {
      const fd = openSync(LOCK, 'wx');
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      return true;
    } catch (e) {
      if (e?.code === 'EEXIST') return false;
      return true; // cannot lock at all (read-only state dir): do not block the proof
    }
  };
  if (create()) return true;
  let pid = 0;
  try {
    pid = Number(readFileSync(LOCK, 'utf8'));
  } catch {
    /* vanished: retry below */
  }
  if (pid && pid !== process.pid && pidAlive(pid)) return false;
  // an empty file is a creator between open and write: not stale yet (verifier finding)
  try {
    if (!pid && Date.now() - statSync(LOCK).mtimeMs < 3000) return false;
  } catch {
    /* gone: create below */
  }
  const claimed = `${LOCK}.stale.${process.pid}`;
  try {
    renameSync(LOCK, claimed);
  } catch {
    return create(); // someone else took it over first; if they hold it create() fails and we stay out
  }
  // what we renamed away may be a live lock another starter had just created: give it back and stay out
  let owner = 0;
  try {
    owner = Number(readFileSync(claimed, 'utf8'));
  } catch {
    /* unreadable: treat as stale */
  }
  if (owner && owner !== process.pid && pidAlive(owner)) {
    try {
      linkSync(claimed, LOCK);
    } catch {
      /* already recreated by someone: they own it */
    }
    try {
      unlinkSync(claimed);
    } catch {
      /* best-effort */
    }
    return false;
  }
  try {
    unlinkSync(claimed);
  } catch {
    /* best-effort */
  }
  return create();
}
function releaseLock() {
  try {
    unlinkSync(LOCK);
  } catch {
    /* best-effort */
  }
}

function clearMarker() {
  try {
    writeFileSync(MARKER, JSON.stringify({ pid: 0, at: 0, ids: [] }));
  } catch {
    /* best-effort */
  }
}

function publishSoon(root) {
  const here = dirname(fileURLToPath(import.meta.url));
  spawn(process.execPath, [join(here, 'wf-publish.mjs')], {
    cwd: root,
    detached: true,
    stdio: 'ignore',
  }).unref();
}

function exec(cmd) {
  return new Promise((resolve) => {
    const chunks = [];
    const p = spawn(cmd[0], cmd.slice(1), { cwd: ROOT, env: HEAP });
    p.stdout.on('data', (d) => chunks.push(d));
    p.stderr.on('data', (d) => chunks.push(d));
    p.on('error', () => resolve({ status: 127, out: '' }));
    p.on('close', (status) => resolve({ status, out: Buffer.concat(chunks).toString('utf8') }));
  });
}

async function pool(tasks, size) {
  const queue = [...tasks];
  const workers = Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length) await queue.shift()();
  });
  await Promise.all(workers);
}

export async function recheck(argv = process.argv) {
  if (!takeLock()) {
    process.stdout.write('wf recheck: another recheck is already running\n');
    return;
  }
  try {
    await recheckRun(argv);
  } finally {
    clearMarker();
    releaseLock();
  }
}

async function recheckRun(argv) {
  const argOnly = argv.indexOf('--only');
  const only = argOnly > 0 ? String(argv[argOnly + 1]).split(',') : null;
  const forceFull = argv.includes('--full');
  // owner 29.11: an outdated step is closed only by a real run on the current code; the cache closes it only on explicit --cached
  const noCache = !argv.includes('--cached');
  const started = Date.now();
  const state = JSON.parse(readFileSync(join(STATE_DIR, 'wf.json'), 'utf8'));
  const stale = new Set(reproveItems(state).map((i) => i.id));
  const open = openDevelopment(state);
  if (open.length) {
    process.stdout.write(
      `wf recheck: development is still open (${open.map((i) => i.id).join(', ')}); tests and gates stay outdated until it is finished\n`,
    );
    return;
  }
  // owner 29.11 brake: downstream proofs are accepted only after the live QA of the finished item gave PASS. Running the
  // (slow) real tests now would pass and then be refused, then repeat every cycle: wait for the QA instead (R.256).
  const holding = state.qaPerItem ? qaHoldingLine(state) : [];
  if (holding.length) {
    process.stdout.write(
      `wf recheck: waits for live QA (${holding.map((q) => q.id).join(', ')}); outdated steps are proven right after it passes\n`,
    );
    return;
  }
  const { run } = await import('./wf.mjs');
  const wf = (args) => run(args);
  const refused = [];
  setMarker(
    GROUPS.flatMap((g) => g.ids).filter((id) => stale.has(id) && (!only || only.includes(id))),
    state.task?.id ?? '',
  );
  const stamp = new Date().toISOString().slice(0, 16);
  const cache = loadCache();
  const log = (s) => process.stdout.write(`${s}\n`);
  let closed = 0;

  for (const id of HISTORIC) {
    if (!stale.has(id) || (only && !only.includes(id))) continue;
    wf([
      'reuse',
      id,
      '--reason',
      'historic fact for its own run or document; later changes do not alter it',
    ]);
    log(`${id}: carried over (historic)`);
    closed += 1;
  }

  for (const it of state.items) {
    if (!stale.has(it.id) || (only && !only.includes(it.id))) continue;
    if (!CPD_STAGES.includes(stageBaseOf(guessStage(it)))) continue;
    wf([
      'reopen',
      it.id,
      '--reason',
      'code changed since this CI/deploy ran: proven again only by a real cpd run',
    ]);
    log(`${it.id}: reopened, waits for cpd (code changed since it was proven)`);
  }

  // Proofs finish in any order (parallel groups), but wf accepts a step only after every earlier category is closed:
  // collect them and close them in category order once all checks are done (otherwise gates are refused and lost).
  const pending = [];
  const close = (ids, evidence) => {
    for (const id of ids) pending.push({ id, evidence });
  };
  const rankOf = (id) => {
    const it = state.items.find((i) => i.id === id);
    const at = STAGE_CANON.indexOf(stageBaseOf(it ? stageNameOf(it) : 'Development'));
    return at < 0 ? STAGE_CANON.indexOf('Development') : at;
  };
  const flush = () => {
    const order = new Map(state.items.map((i, at) => [i.id, at]));
    pending.sort((a, b) => rankOf(a.id) - rankOf(b.id) || order.get(a.id) - order.get(b.id));
    for (const { id, evidence } of pending) {
      const r = wf(['done', id, '--evidence', evidence]);
      if (r.code === 0) closed += 1;
      else refused.push(`${id}: ${r.out.split('\n')[0]}`);
    }
  };

  const work = [];
  for (const g of GROUPS) {
    const ids = g.ids.filter((id) => stale.has(id) && (!only || only.includes(id)));
    if (!ids.length) continue;
    const manifest = scopeManifest(g.paths);
    const hash = manifestHash(manifest);
    const prev = cache[g.key];
    if (!noCache && prev && prev.hash === hash) {
      close(
        ids,
        `wf recheck ${stamp}: inputs unchanged since ${prev.at} (${hash.slice(0, 8)}); ${prev.line}`,
      );
      for (const id of ids) log(`${id}: PASS (cached, ${prev.line})`);
      continue;
    }
    work.push({ g, ids, manifest, hash, prev });
  }

  const runOne = async ({ g, ids, manifest, hash, prev }) => {
    let cmd = g.cmd;
    let scope = '';
    if (g.incremental && !forceFull && prev?.manifest) {
      const plan = vitestPlan(changedPaths(prev.manifest, manifest), g.cmd);
      if (plan.cmd === null && !noCache) {
        cache[g.key] = { hash, at: stamp, line: prev.line, manifest };
        close(
          ids,
          `wf recheck ${stamp}: ${plan.scope} since the last passing run (${prev.at}); ${prev.line}`,
        );
        for (const id of ids) log(`${id}: PASS (${plan.scope})`);
        return;
      }
      // plan.cmd === null means nothing test-relevant changed; without --cached that is still no proof, so run the full command
      cmd = plan.cmd ?? g.cmd;
      scope = plan.scope;
      if (plan.scanning && plan.cmd !== null) {
        const guards = Object.keys(manifest).filter(
          (f) => /^tests\/[^/]+\.test\.[jt]sx?$/.test(f) && SCANNING_TEST_RE.test(f),
        );
        cmd = [...cmd, ...guards];
      }
    }
    const t0 = Date.now();
    const r = await exec(cmd);
    const line = `${cmd.slice(0, 6).join(' ')}${cmd.length > 6 ? ' …' : ''} -> exit ${r.status}${scope ? ` (${scope})` : ''}, ${((Date.now() - t0) / 1000).toFixed(1)}s`;
    if (r.status === 0) {
      cache[g.key] = { hash, at: stamp, line, ...(g.incremental ? { manifest } : {}) };
      close(ids, `wf recheck ${stamp}: ${line}`);
      for (const id of ids) log(`${id}: PASS (${line})`);
    } else {
      for (const id of ids) log(`${id}: FAIL (${line}), left open`);
      log(r.out.split('\n').slice(-25).join('\n'));
      process.exitCode = 1;
    }
  };

  if (work.length) publishSoon(ROOT);
  const light = work.filter((w) => !w.g.heavy).map((w) => () => runOne(w));
  const heavy = work.filter((w) => w.g.heavy).map((w) => () => runOne(w));
  await pool(light, 2);
  await pool(heavy, 1);

  saveCache(cache);
  flush();
  for (const r of refused) log(`refused: ${r}`);
  for (const id of CI_ONLY) if (stale.has(id)) log(`${id}: needs a pushed commit (cpd)`);
  if (closed) {
    const here = dirname(fileURLToPath(import.meta.url));
    spawn(process.execPath, [join(here, 'wf-publish.mjs')], {
      cwd: ROOT,
      detached: true,
      stdio: 'ignore',
    }).unref();
  }
  log(`wf recheck: ${closed} step(s) closed in ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

if (import.meta.url === `file://${process.argv[1]}`) await recheck();

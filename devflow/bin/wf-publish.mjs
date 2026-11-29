#!/usr/bin/env node
/**
 * Publishes the live wf snapshot to a dedicated git branch (config.publish.branch) through the GitHub REST API,
 * so a widget on another machine can fetch it. One file per source: <dir>/<source>.json. Never fails the caller.
 *
 * Debounce: one publisher runs at a time (lock file); events that arrive meanwhile set a dirty flag and the
 * running publisher goes again after minIntervalMs, so a burst of wf events becomes one or two pushes.
 */
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { buildSnapshot } from './wf-snapshot.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFIG = JSON.parse(readFileSync(join(HERE, '..', 'devflow.config.json'), 'utf8'));
const PUB = CONFIG.publish ?? {};
const ROOT = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const STATE = join(ROOT, CONFIG.stateDir);
const LOCK = join(STATE, '.publish.lock');
const DIRTY = join(STATE, '.publish.dirty');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const git = (args, opts = {}) =>
  execFileSync('git', args, {
    encoding: 'utf8',
    cwd: ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
    ...opts,
  }).trim();

function source() {
  const id = (process.env.CLAUDE_CODE_SESSION_ID ?? process.env.CLAUDE_SESSION_ID ?? '').slice(-8);
  return `${basename(ROOT)}${id ? `-${id}` : ''}`.replace(/[^A-Za-z0-9._-]/g, '_');
}

/** One commit on the state branch: parent tip + this source's file. Plumbing only, the working tree is never touched. */
function push(snapshot) {
  const path = `${PUB.dir}/${source()}.json`;
  let parent = '';
  try {
    git(['fetch', '--quiet', '--depth=1', 'origin', PUB.branch]);
    parent = git(['rev-parse', 'FETCH_HEAD']);
  } catch {
    /* the branch does not exist yet: the first commit is an orphan */
  }
  const index = join(STATE, '.publish.index');
  const env = { ...process.env, GIT_INDEX_FILE: index };
  rmSync(index, { force: true });
  if (parent) git(['read-tree', parent], { env });
  // Inbox entries the cloud side has already applied are dropped from the branch (the widget sees them as items).
  if (parent) {
    let applied = [];
    try {
      applied = JSON.parse(readFileSync(join(STATE, 'wf.json'), 'utf8')).applied ?? [];
    } catch {
      /* no state: keep everything */
    }
    if (applied.length) {
      const listed = git(['ls-tree', '-r', '--name-only', parent, 'inbox/'], { env }).split('\n');
      for (const f of listed.filter(Boolean)) {
        if (applied.includes(basename(f, '.json')))
          git(['update-index', '--force-remove', f], { env });
      }
    }
  }
  const blob = git(['hash-object', '-w', '--stdin'], { input: `${JSON.stringify(snapshot)}\n` });
  git(['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], { env });
  // The project's logo (only when the config names one) travels on the branch so the widget never reads the project folder.
  for (const key of ['logo', 'logoLight']) {
    const logoRel = snapshot.project?.[key];
    const logoSrc = join(ROOT, String(CONFIG[key] ?? ''));
    if (logoRel && existsSync(logoSrc) && statSync(logoSrc).size <= 400000) {
      const lb = git(['hash-object', '-w', logoSrc]);
      git(['update-index', '--add', '--cacheinfo', `100644,${lb},${logoRel}`], { env });
    }
  }
  // The native widget updates itself from this branch: source + content hash as the version.
  const widgetSrc = join(ROOT, 'devflow', 'native', 'ProgressWidget.swift');
  if (existsSync(widgetSrc)) {
    const body = readFileSync(widgetSrc);
    const revOf = (t) => Number(/devflow-widget-rev: (\d+)/.exec(t)?.[1] ?? 0);
    // Never roll the widget back: a checkout with an older build keeps what the branch already has.
    const remoteSrc = parent ? git(['show', `${parent}:widget/ProgressWidget.swift`]) : '';
    if (revOf(remoteSrc) <= revOf(body.toString('utf8'))) {
      const srcBlob = git(['hash-object', '-w', '--stdin'], { input: body.toString('utf8') });
      const verBlob = git(['hash-object', '-w', '--stdin'], {
        input: `${createHash('sha256').update(body).digest('hex')}\n`,
      });
      git(
        ['update-index', '--add', '--cacheinfo', `100644,${srcBlob},widget/ProgressWidget.swift`],
        {
          env,
        },
      );
      git(['update-index', '--add', '--cacheinfo', `100644,${verBlob},widget/VERSION`], { env });
    }
  }
  const tree = git(['write-tree'], { env });
  const message = `wf-state ${snapshot.tasks[0]?.task ?? 'idle'} ${snapshot.tasks[0]?.pct ?? 0}%`;
  const commit = git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'wf',
      GIT_AUTHOR_EMAIL: 'wf@localhost',
      GIT_COMMITTER_NAME: 'wf',
      GIT_COMMITTER_EMAIL: 'wf@localhost',
    },
  });
  git(['push', '--quiet', 'origin', `${commit}:refs/heads/${PUB.branch}`]);
  rmSync(index, { force: true });
}

/** True for test runs and mutation sandboxes: they must never publish a snapshot of their copied state (a ghost task tab). */
const isSandbox = () =>
  Boolean(process.env.VITEST || process.env.STRYKER_MUTATOR_WORKER) ||
  /[\\/]\.stryker-tmp[\\/]/.test(ROOT) ||
  /^sandbox-/.test(basename(ROOT));

/** Removes one source's file from the state branch (cleanup of a ghost tab). */
function dropSource(name) {
  const path = `${PUB.dir}/${name}.json`;
  git(['fetch', '--quiet', '--depth=1', 'origin', PUB.branch]);
  const parent = git(['rev-parse', 'FETCH_HEAD']);
  const index = join(STATE, '.publish.index');
  const env = { ...process.env, GIT_INDEX_FILE: index };
  rmSync(index, { force: true });
  git(['read-tree', parent], { env });
  git(['update-index', '--force-remove', path], { env });
  const tree = git(['write-tree'], { env });
  const commit = git(['commit-tree', tree, '-p', parent, '-m', `wf-state drop ${name}`], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'wf',
      GIT_AUTHOR_EMAIL: 'wf@localhost',
      GIT_COMMITTER_NAME: 'wf',
      GIT_COMMITTER_EMAIL: 'wf@localhost',
    },
  });
  git(['push', '--quiet', 'origin', `${commit}:refs/heads/${PUB.branch}`]);
  rmSync(index, { force: true });
}

async function main() {
  if (!PUB.branch || !CONFIG.repo) return;
  const di = process.argv.indexOf('--drop-source');
  if (di > 0 && /^[A-Za-z0-9._-]+$/.test(process.argv[di + 1] ?? '')) {
    dropSource(process.argv[di + 1]);
    return;
  }
  if (isSandbox()) return;
  writeFileSync(DIRTY, '1');
  if (existsSync(LOCK)) {
    const age = Date.now() - Number(readFileSync(LOCK, 'utf8') || 0);
    if (age < 60000) return; // another publisher is running and will see the dirty flag
  }
  writeFileSync(LOCK, String(Date.now()));
  try {
    while (existsSync(DIRTY)) {
      rmSync(DIRTY, { force: true });
      push(buildSnapshot({ root: ROOT, label: source() }));
      writeFileSync(LOCK, String(Date.now()));
      await sleep(PUB.minIntervalMs ?? 3000);
    }
  } catch (e) {
    console.error(
      `wf-publish: skipped (${e instanceof Error ? e.message.split('\n')[0] : 'error'})`,
    );
  } finally {
    rmSync(LOCK, { force: true });
  }
}

await main();

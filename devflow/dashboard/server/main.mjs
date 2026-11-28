#!/usr/bin/env node
/** SPO-639 (W17 B2): starts the Dev Console on 127.0.0.1:5174 (strict port; never falls back to another one). */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collect, isTaskId, readDoc, validateSnapshot, widgetFeed } from './collector.mjs';
import { issueOf, linearOf, loadKey } from './linear.mjs';
import { cleanOp, pushInbox } from './queue-push.mjs';
import { createDashServer } from './server.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
let PORT = Number(process.env.DEV_DASH_PORT ?? 5174);
/** @param {...string} a */
const git = (...a) =>
  execFileSync('git', a, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 8000,
  }).trim();

/** Fetches the published state branch (other sessions' plans) at most every 15 s; best effort, never throws. */
let stateBranch = 'wf-state';
let publishedAt = 0;
function refreshPublished() {
  if (Date.now() - publishedAt < 15000) return;
  publishedAt = Date.now();
  try {
    git('fetch', '-q', 'origin', `+refs/heads/${stateBranch}:refs/remotes/origin/${stateBranch}`);
  } catch {
    /* offline or no remote: the last fetched copy is used */
  }
}

/** gh is optional; results are cached for a minute so polling never hammers the API. */
/** @type {Map<string, { at: number, out: string }>} */
const ghCache = new Map();
const gh = (/** @type {string} */ path) => {
  const hit = ghCache.get(path);
  if (hit && Date.now() - hit.at < 60000) return hit.out;
  const out = execFileSync('gh', ['api', path], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 8000,
  });
  ghCache.set(path, { at: Date.now(), out });
  return out;
};

/** Linear status of the tasks in flight, refreshed at most once a minute in the background (never blocks a poll). */
let linearCache = { at: 0, data: {} };
let linearBusy = false;
function refreshLinear(/** @type {string[]} */ ids) {
  if (linearBusy || Date.now() - linearCache.at < 60000 || !ids.length) return;
  linearBusy = true;
  linearOf({ key: loadKey(ROOT), ids })
    .then((data) => (linearCache = { at: Date.now(), data }))
    .catch(() => {})
    .finally(() => (linearBusy = false));
}

let brand = 'DEV';
try {
  const cfg = JSON.parse(readFileSync(join(ROOT, 'devflow', 'devflow.config.json'), 'utf8'));
  brand = cfg.brand ?? brand;
  PORT = Number(process.env.DEV_DASH_PORT ?? cfg.dashboardPort ?? PORT);
  stateBranch = cfg.publish?.branch ?? stateBranch;
} catch {
  /* config is optional */
}

const server = createDashServer({
  meta: {
    brand,
    get build() {
      return startDigest.slice(0, 12);
    },
  },
  uiRoot: join(HERE, '../ui'),
  port: PORT,
  doc: (id, dir, name) => readDoc(ROOT, id, dir, name),
  queue: (/** @type {any} */ body) =>
    pushInbox({ root: ROOT, branch: stateBranch, op: cleanOp(body) }),
  widget: () => {
    refreshPublished();
    return widgetFeed(git);
  },
  linearIssue: (/** @type {string} */ id) =>
    isTaskId(id) ? issueOf({ key: loadKey(ROOT), id }) : null,
  collect: () => {
    refreshPublished();
    const first = collect({ root: ROOT, git, gh });
    refreshLinear(first.tasks.map((/** @type {{ id: string }} */ x) => x.id));
    const snap = collect({ root: ROOT, git, gh, linear: linearCache.data });
    const problems = validateSnapshot(snap);
    return problems.length
      ? { v: snap.v, error: 'snapshot-rejected', problems: problems.slice(0, 5) }
      : snap;
  },
});
server.on('error', (e) => {
  console.error(
    `[dev-dashboard] cannot listen on 127.0.0.1:${PORT}: ${/** @type {NodeJS.ErrnoException} */ (e).code ?? e.message}`,
  );
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => console.log(`[dev-dashboard] http://127.0.0.1:${PORT}`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));

// A new build must not need a manual restart: the server hashes its own files and, when they change, starts a fresh
// copy of itself on the same port and exits (content hash, not mtime, so clock skew between machines cannot hide it).
const digest = () => {
  try {
    const h = createHash('sha256');
    for (const dir of [HERE, join(HERE, '../ui')])
      for (const f of readdirSync(dir).sort()) h.update(readFileSync(join(dir, f)));
    return h.digest('hex');
  } catch {
    return '';
  }
};
const startDigest = digest();
setInterval(() => {
  const now = digest();
  if (!now || now === startDigest) return;
  server.close(() => {
    spawn(process.execPath, process.argv.slice(1), {
      cwd: process.cwd(),
      env: process.env,
      detached: true,
      stdio: 'ignore',
    }).unref();
    process.exit(0);
  });
}, 5000).unref();

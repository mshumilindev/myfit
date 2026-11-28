/**
 * Writes one owner-queue operation to the published state branch as `inbox/<task>/<id>.json`.
 * Git plumbing only (a temporary index), so the working tree and the checked-out branch are never touched.
 * The same file format the native widget writes; `wf inbox` ingests it idempotently.
 */
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';

const OPS = new Set(['enqueue', 'edit', 'move', 'up', 'cancel', 'answer', 'dismiss']);
const SAFE = /^[A-Za-z0-9._-]{1,60}$/;

/**
 * Validates an operation coming from a browser; returns the clean record or null.
 * @param {any} body
 */
export function cleanOp(body) {
  if (!body || typeof body !== 'object' || !OPS.has(body.op)) return null;
  if (!SAFE.test(String(body.task ?? ''))) return null;
  const op = String(body.op);
  if (op === 'answer' || op === 'dismiss') {
    // a question (ASK.n) the owner answers or dismisses; the answer text may be longer than a queue line
    const question = typeof body.question === 'string' ? body.question : '';
    if (!SAFE.test(question)) return null;
    const answer =
      typeof body.text === 'string' ? body.text.replace(/\s+/g, ' ').trim().slice(0, 400) : '';
    if (op === 'answer' && !answer) return null;
    return {
      v: 1,
      id: `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      op,
      task: String(body.task),
      question,
      ...(answer ? { text: answer, via: 'dashboard' } : {}),
      ts: Date.now(),
    };
  }
  const item = typeof body.item === 'string' ? body.item : '';
  if (op !== 'enqueue' && !SAFE.test(item)) return null;
  const text =
    typeof body.text === 'string' ? body.text.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  if ((op === 'enqueue' || op === 'edit') && !text) return null;
  const stage = typeof body.stage === 'string' ? body.stage.trim().slice(0, 40) : '';
  if (op === 'move' && !stage) return null;
  const id = `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    v: 1,
    id,
    op,
    task: String(body.task),
    ...(text ? { text } : {}),
    ...(stage ? { stage } : {}),
    ...(item ? { item } : {}),
    ts: Date.now(),
  };
}

/**
 * @param {{ root: string, branch?: string, remote?: string, op: ReturnType<typeof cleanOp> }} a
 * @returns {boolean} true when the branch accepted the push
 */
export function pushInbox({ root, branch = 'wf-state', remote = 'origin', op }) {
  if (!op) return false;
  const idx = join(tmpdir(), `wf-inbox-${process.pid}-${Date.now()}.index`);
  const env = {
    ...process.env,
    GIT_INDEX_FILE: idx,
    GIT_AUTHOR_NAME: 'Dev Console',
    GIT_AUTHOR_EMAIL: 'console@localhost',
    GIT_COMMITTER_NAME: 'Dev Console',
    GIT_COMMITTER_EMAIL: 'console@localhost',
  };
  /** @param {string[]} args @param {string} [input] */
  const git = (args, input) =>
    execFileSync('git', args, {
      cwd: root,
      env,
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 15000,
    }).trim();
  const path = `inbox/${op.task}/${op.id}.json`;
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      git(['fetch', '-q', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`]);
      const parent = git(['rev-parse', `refs/remotes/${remote}/${branch}`]);
      rmSync(idx, { force: true });
      git(['read-tree', parent]);
      const blob = git(['hash-object', '-w', '--stdin'], `${JSON.stringify(op)}\n`);
      git(['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`]);
      const tree = git(['write-tree']);
      const commit = git([
        'commit-tree',
        tree,
        '-p',
        parent,
        '-m',
        `console queue: ${op.op} ${op.id}`,
      ]);
      try {
        git(['push', '-q', remote, `${commit}:refs/heads/${branch}`]);
        return true;
      } catch {
        /* non-fast-forward: fetch again and retry */
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    rmSync(idx, { force: true });
  }
}

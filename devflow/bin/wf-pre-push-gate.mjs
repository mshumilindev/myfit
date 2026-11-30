#!/usr/bin/env node
/**
 * git pre-push gate (E5): a Claude session may push only inside the owner's `cpd` window.
 * The owner's own terminal is never gated; publishing the wf state branch is not a cpd push.
 * `--state-only` exits 0 when the parent `git push` targets nothing but refs/heads/wf-state.
 */
import { join, resolve } from 'node:path';
import { cpdAt, CPD_TTL_MS } from '../core/wf-cpd.mjs';

const args = String(process.env.WF_PUSH_CMD ?? '')
  .trim()
  .split(/\s+/)
  .filter(Boolean);
const pushIdx = args.indexOf('push');
const refspecs = pushIdx < 0 ? [] : args.slice(pushIdx + 1).filter((a) => !a.startsWith('-'));
// `origin <sha>:refs/heads/wf-state`: the first positional is the remote, the rest are refspecs
const targets = refspecs.slice(1).map((r) =>
  r
    .split(':')
    .pop()
    .replace(/^refs\/heads\//, ''),
);
const widening = args.some(
  (a) => /^--?(all|mirror|tags|follow-tags|delete|prune|force|f)\b/.test(a) || a.startsWith('+'),
);
const stateOnly = !widening && targets.length > 0 && targets.every((t) => t === 'wf-state');
if (process.argv.includes('--state-only')) process.exit(stateOnly ? 0 : 1);
if (stateOnly) process.exit(0);
if (!process.env.CLAUDECODE && !process.env.CLAUDE_CODE_ENTRYPOINT) process.exit(0);
const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
const at = cpdAt(
  join(process.env.WF_STATE_DIR ?? join(root, '.claude', 'state'), 'cpd-ok.json'),
  process.env.WF_TRANSCRIPT_ROOT || undefined,
);
if (at && Date.now() - at < CPD_TTL_MS) process.exit(0);
console.error(
  'E5 cpd: git push from a Claude session is allowed only within 4 h after the owner wrote `cpd` in chat (CLAUDE.md). Blocked by git, not by a chat hook.',
);
process.exit(1);

#!/usr/bin/env node
/** git pre-push gate (E5): a Claude session may push only inside the owner's `cpd` window. The owner's own terminal is never gated. */
import { join, resolve } from 'node:path';
import { cpdAt, CPD_TTL_MS } from '../core/wf-cpd.mjs';

if (!process.env.CLAUDECODE && !process.env.CLAUDE_CODE_ENTRYPOINT) process.exit(0);
const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
const at = cpdAt(join(process.env.WF_STATE_DIR ?? join(root, '.claude', 'state'), 'cpd-ok.json'));
if (at && Date.now() - at < CPD_TTL_MS) process.exit(0);
console.error(
  'E5 cpd: git push from a Claude session is allowed only within 4 h after the owner wrote `cpd` in chat (CLAUDE.md). Blocked by git, not by a chat hook.',
);
process.exit(1);

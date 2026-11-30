#!/usr/bin/env node
/** PreToolUse(Artifact) hook: exit 2 + stderr blocks a design canvas call made outside a wf Design item. Never throws. */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { designGate } from '../core/wf-design-gate.mjs';

try {
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
  const file = join(process.env.WF_STATE_DIR ?? join(root, '.claude', 'state'), 'wf.json');
  if (!existsSync(file)) process.exit(0);
  const payload = JSON.parse(readFileSync(0, 'utf8') || '{}');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  const v = designGate({ tool: payload.tool_name, input: payload.tool_input ?? {}, state });
  if (v.block) {
    console.error(v.reason);
    process.exit(2);
  }
} catch {
  /* a broken hook never traps a session */
}
process.exit(0);

#!/usr/bin/env node
/** PreToolUse(Edit|Write|Bash): exit 2 + stderr blocks a call that breaks an enforced owner rule. Never throws. */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { toolRule } from '../core/wf-enforce.mjs';

try {
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
  const dir = process.env.WF_STATE_DIR ?? join(root, '.claude', 'state');
  const payload = JSON.parse(readFileSync(0, 'utf8') || '{}');
  const mark = join(dir, 'cpd-ok.json');
  const cpdAt = existsSync(mark) ? Number(JSON.parse(readFileSync(mark, 'utf8')).at) || 0 : 0;
  const why = toolRule({ tool: payload.tool_name, input: payload.tool_input ?? {}, cpdAt });
  if (why) {
    console.error(`wf-enforce: ${why}`);
    process.exit(2);
  }
} catch {
  /* a broken hook never traps a session */
}
process.exit(0);

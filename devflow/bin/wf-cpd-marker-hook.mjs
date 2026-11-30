#!/usr/bin/env node
/** UserPromptSubmit: the owner's word `cpd` opens the push/deploy window (E5). Only the owner's prompt can do it. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isCpdCommand } from '../core/wf-cpd.mjs';

try {
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
  const dir = process.env.WF_STATE_DIR ?? join(root, '.claude', 'state');
  const p = JSON.parse(readFileSync(0, 'utf8') || '{}');
  if (isCpdCommand(p.prompt)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'cpd-ok.json'), JSON.stringify({ at: Date.now() }));
  }
} catch {
  /* never traps a session */
}
process.exit(0);

#!/usr/bin/env node
/** PostToolUse / Stop hook: turns owner messages that arrived mid-turn into wf items (R.n). Never throws, never blocks. */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isValidState } from '../core/wf-core.mjs';
import {
  labelOf,
  queuedMessages,
  readCursor,
  worthAdding,
  writeCursor,
} from '../core/wf-intake.mjs';

try {
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
  const config = JSON.parse(
    readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '..', 'devflow.config.json'),
      'utf8',
    ),
  );
  const dir = process.env.WF_STATE_DIR ?? join(root, config.stateDir);
  const file = join(dir, 'wf.json');
  let transcript = '';
  try {
    transcript = JSON.parse(readFileSync(0, 'utf8')).transcript_path ?? '';
  } catch {
    /* no payload */
  }
  if (transcript && existsSync(transcript) && existsSync(file)) {
    const cursorFile = join(dir, 'wf-intake.json');
    const since = readCursor(cursorFile);
    const fresh = queuedMessages(readFileSync(transcript, 'utf8'), since);
    if (fresh.length) {
      const state = JSON.parse(readFileSync(file, 'utf8'));
      const wf = fileURLToPath(new URL('./wf.mjs', import.meta.url));
      if (isValidState(state) && state.task) {
        let n = state.items.filter((i) => i.id.startsWith('R.')).length;
        const known = new Set(state.items.map((i) => i.text));
        for (const m of fresh) {
          if (!worthAdding(m.text) || known.has(labelOf(m.text))) continue;
          n += 1;
          known.add(labelOf(m.text));
          spawnSync('node', [wf, 'add', `R.${n}`, '--kind', 'extra', '--text', labelOf(m.text)], {
            cwd: root,
            env: { ...process.env, WF_PUBLISH: '0' },
            timeout: 6000,
          });
        }
      }
      writeCursor(cursorFile, fresh[fresh.length - 1].ts);
    }
  }
} catch {
  /* a broken hook must never trap a session */
}

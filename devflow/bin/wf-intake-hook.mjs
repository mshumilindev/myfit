#!/usr/bin/env node
/** PostToolUse / Stop hook: turns owner messages that arrived mid-turn into wf items (R.n). Never throws, never blocks. */
import { existsSync, readFileSync, statSync } from 'node:fs';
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
  let event = '';
  try {
    const payload = JSON.parse(readFileSync(0, 'utf8'));
    transcript = payload.transcript_path ?? '';
    event = payload.hook_event_name ?? '';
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
  // While Claude is working there is always one item in progress, so the widget pulses: when none is, the next open item starts.
  if (event === 'PostToolUse' && existsSync(file)) {
    const state = JSON.parse(readFileSync(file, 'utf8'));
    const fresh = Date.now() - statSync(file).mtimeMs < 6 * 3600 * 1000;
    if (
      fresh &&
      isValidState(state) &&
      state.task &&
      !state.items.some((i) => i.status === 'doing')
    ) {
      const open = state.items.filter((i) => i.status === 'todo');
      const next = open.find((i) => i.id.startsWith('R.')) ?? open[0];
      if (next) {
        const wf = fileURLToPath(new URL('./wf.mjs', import.meta.url));
        spawnSync('node', [wf, 'doing', next.id], { cwd: root, timeout: 6000 });
      }
    }
  }
} catch {
  /* a broken hook must never trap a session */
}

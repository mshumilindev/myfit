#!/usr/bin/env node
/** PostToolUse / Stop hook: turns owner messages that arrived mid-turn into wf items (R.n). Never throws, never blocks. */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isValidState, nextItem, stageNameOf } from '../core/wf-core.mjs';
import { kickInbox } from '../core/wf-inbox.mjs';
import {
  budLabelOf,
  budOf,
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
  let tool = '';
  let command = '';
  try {
    const payload = JSON.parse(readFileSync(0, 'utf8'));
    transcript = payload.transcript_path ?? '';
    event = payload.hook_event_name ?? '';
    tool = payload.tool_name ?? '';
    command = String(payload.tool_input?.command ?? '');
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
          const bud = budOf(m.text);
          const label = bud ? budLabelOf(bud) : labelOf(m.text);
          if (!worthAdding(m.text) || known.has(label)) continue;
          n += 1;
          known.add(label);
          const flags = bud ? ['--locked', '--owner', m.text, '--feature', 'Later'] : [];
          spawnSync(
            'node',
            [wf, 'add', `${bud ? 'L' : 'R'}.${n}`, '--kind', 'extra', '--text', label, ...flags],
            {
              cwd: root,
              env: { ...process.env, WF_PUBLISH: '0' },
              timeout: 6000,
            },
          );
        }
      }
      writeCursor(cursorFile, fresh[fresh.length - 1].ts);
    }
  }
  if (event === 'PostToolUse' && existsSync(file)) kickInbox({ root, dir });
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
      const ordered = nextItem(state);
      const next = open.find((i) => i.id.startsWith('R.')) ?? ordered;
      // a category just closed: do not roll into the next one, the owner reviews and approves (their next message starts it)
      const paused = state.boundary && next && stageNameOf(next) !== state.boundary.stage;
      if (next && !paused) {
        const wf = fileURLToPath(new URL('./wf.mjs', import.meta.url));
        spawnSync('node', [wf, 'doing', next.id], { cwd: root, timeout: 6000 });
      }
    }
  }
  // After `wf done`: say what is next in order, or that the pause is now allowed (a category just closed).
  if (
    event === 'PostToolUse' &&
    tool === 'Bash' &&
    /wf(\.mjs)?\s+done\b/.test(command) &&
    existsSync(file)
  ) {
    const state = JSON.parse(readFileSync(file, 'utf8'));
    if (isValidState(state) && state.task) {
      const nx = nextItem(state);
      let msg = '';
      if (!nx) msg = 'wf: nothing open. Name what is blocked on cpd and finish.';
      else if (state.boundary && stageNameOf(nx) !== state.boundary.stage)
        msg = `wf: category «${state.boundary.stage}» is fully done. A pause for the owner's review is allowed now; next category «${stageNameOf(nx)}» (${nx.id}) starts on their go-ahead.`;
      else
        msg = `wf: next in order: ${nx.id} (${stageNameOf(nx)}). Do it now, no pause until the category is closed.`;
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: msg },
        }),
      );
    }
  }
  // `wf doing <id>`: work has started, so it must be watched until it ends (tests, CI, deploys, long jobs).
  if (
    event === 'PostToolUse' &&
    tool === 'Bash' &&
    /wf(\.mjs)?\s+doing\b/.test(command) &&
    existsSync(file)
  ) {
    const state = JSON.parse(readFileSync(file, 'utf8'));
    const cur = isValidState(state) ? state.items.find((i) => i.status === 'doing') : null;
    if (cur) {
      const msg = `wf: ${cur.id} is now in progress. Do not go idle: if it runs in the background (a test run, CI, a deploy, a build), attach active monitoring right now (Monitor on its output, an until-loop on its status) and keep working until it is fully green, then wf done ${cur.id} --evidence. After the owner's cpd the same holds: no stop until CI and deploy are green. Keep the card text true: wf note ${cur.id} "<what is happening now>" whenever the step changes.`;
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: msg },
        }),
      );
    }
  }
  // A commit is the moment a step's work is finished: say so, so the item is closed before the next step starts.
  if (
    event === 'PostToolUse' &&
    tool === 'Bash' &&
    /\bgit\s+commit\b/.test(command) &&
    existsSync(file)
  ) {
    const state = JSON.parse(readFileSync(file, 'utf8'));
    if (isValidState(state) && state.task) {
      const doing = state.items.filter((i) => i.status === 'doing').map((i) => i.id);
      const extra =
        doing.length > 1
          ? ` More than one item is in progress (${doing.join(', ')}): only one may be.`
          : '';
      if (doing.length) {
        const msg = `wf: you just committed. If the work of ${doing.join(', ')} is finished, run now: node scripts/wf.mjs done <id> --evidence "<proof>" (then the next item starts). If it is not finished, keep it doing; if it cannot go on, wf block/skip it with a reason.${extra}`;
        process.stdout.write(
          JSON.stringify({
            hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: msg },
          }),
        );
      }
    }
  }
} catch {
  /* a broken hook must never trap a session */
}

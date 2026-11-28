#!/usr/bin/env node
/** SPO-639 (WF-C): SessionStart / UserPromptSubmit hook. stdout becomes context, so every turn starts with `wf status`. Never throws. */
import { kickInbox } from '../core/wf-inbox.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isValidState, renderStatus } from '../core/wf-core.mjs';

try {
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
  const file = join(process.env.WF_STATE_DIR ?? join(root, '.claude/state'), 'wf.json');
  if (existsSync(file)) kickInbox({ root, dir: dirname(file), sync: true, throttleMs: 3000 });
  const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  let prompt = '';
  try {
    prompt = JSON.parse(readFileSync(0, 'utf8')).prompt ?? '';
  } catch {
    /* no stdin payload (SessionStart) */
  }
  // Every substantive owner message becomes a wf item mechanically (R.n), so progress never depends on remembering to add it.
  const text = prompt.replace(/\s+/g, ' ').trim();
  const label = `Owner request: ${text.slice(0, 90)}`;
  if (
    state &&
    isValidState(state) &&
    state.task &&
    text.length > 4 &&
    text.length < 1500 &&
    !/^(cpd|ok|ок|так|ні|ага|дякую|дяки|thanks|yes|no|continue)\W*$|^<|^this session is being continued/i.test(
      text,
    ) &&
    !state.items.some((i) => i.id.startsWith('R.') && i.text === label)
  ) {
    const n = state.items.filter((i) => i.id.startsWith('R.')).length + 1;
    const wf = fileURLToPath(new URL('./wf.mjs', import.meta.url));
    spawnSync('node', [wf, 'add', `R.${n}`, '--kind', 'extra', '--text', label], {
      cwd: root,
      env: { ...process.env, WF_PUBLISH: '0' },
      timeout: 6000,
    });
    // The request starts now: mark it in progress so the widget shows a pulsing square before any work begins.
    if (!state.items.some((i) => i.status === 'doing')) {
      spawnSync('node', [wf, 'doing', `R.${n}`], {
        cwd: root,
        env: { ...process.env, WF_PUBLISH: '0' },
        timeout: 6000,
      });
      state.items.push({ id: `R.${n}`, text: label, status: 'doing', kind: 'extra' });
    } else {
      state.items.push({ id: `R.${n}`, text: label, status: 'todo', kind: 'extra' });
    }
  }
  if (state && isValidState(state) && state.task) {
    console.log(`[wf]\n${renderStatus(state)}`);
    console.log(
      'Новий запит власника посеред роботи = `wf add`, а не зупинка. Не питай підтверджень; блокер лише cpd/access/legal/irreversible/design.',
    );
  } else {
    console.log(
      '[wf] немає активної задачі: для цього запиту спершу `node scripts/wf.mjs start <ID>` і `wf add` по пунктах плану, потім роби до доказу.',
    );
  }
  // Heartbeat: publishing on every prompt makes this chat the newest source, so the widget follows it.
  try {
    const pub = fileURLToPath(new URL('./wf-publish.mjs', import.meta.url));
    spawn('node', [pub], { cwd: root, detached: true, stdio: 'ignore' }).unref();
  } catch {
    /* the heartbeat is best-effort */
  }
  // owner said "cpd": show every ready-for-cpd branch so none is forgotten (SPO-639)
  if (/\bcpd\b/i.test(prompt)) {
    console.log(
      execFileSync('node', [join(root, 'scripts/cpd-preflight.mjs')], {
        encoding: 'utf8',
        timeout: 8000,
      }).trim(),
    );
  }
} catch {
  /* a broken hook must never trap a session */
}

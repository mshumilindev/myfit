/**
 * Owner queue inbox. The widget on the owner's Mac commits small JSON files to the wf-state branch:
 *   inbox/<task>/<id>.json  {v:1, id, op: enqueue|edit|move|up|cancel|na|answer|dismiss|rerun, task, text?, stage?, item?, ts}
 * This module is pure: it turns such files into wf events for the active task. Anything malformed is ignored, text is
 * only ever data (cleaned and capped, never executed), and every event carries `ref` so a repeat is a no-op.
 */
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ID_RE, cleanQueueText, cleanQuestion } from './wf-core.mjs';

const OPS = {
  enqueue: 'enqueue',
  edit: 'qedit',
  move: 'qmove',
  up: 'qup',
  cancel: 'qcancel',
  na: 'na',
  answer: 'answer',
  dismiss: 'dismissq',
  rerun: 'rerunreq',
  reverify: 'reverify',
};

/** @param {{path:string, body:string}[]} files @param {any} state @param {number} now */
export function eventsFromInbox(files, state, now = Date.now()) {
  if (!state?.task) return [];
  const applied = new Set(state.applied ?? []);
  const out = [];
  for (const f of files) {
    let e;
    try {
      e = JSON.parse(f.body);
    } catch {
      continue;
    }
    if (!e || e.v !== 1 || !ID_RE.test(e.id ?? '') || !OPS[e.op]) continue;
    if (e.task !== state.task.id || applied.has(e.id)) continue;
    const type = OPS[e.op];
    const ts = Number.isFinite(e.ts) ? e.ts : now;
    if (type === 'enqueue') {
      if (!cleanQueueText(e.text)) continue;
      out.push({
        type,
        ts,
        ref: e.id,
        clientId: e.id,
        text: cleanQueueText(e.text),
        stage: e.stage,
      });
    } else if (type === 'answer' || type === 'dismissq') {
      // the owner answers or dismisses a question: `question` is the ASK.n id
      if (!ID_RE.test(e.question ?? '')) continue;
      if (type === 'answer' && !cleanQuestion(e.text)) continue;
      out.push({
        type,
        ts,
        ref: e.id,
        question: e.question,
        ...(type === 'answer'
          ? { text: cleanQuestion(e.text), via: e.via === 'dashboard' ? 'dashboard' : 'widget' }
          : {}),
      });
    } else if (ID_RE.test(e.item ?? '')) {
      out.push({
        type,
        ts,
        ref: e.id,
        item: e.item,
        ...(type === 'qedit' ? { text: cleanQueueText(e.text) } : {}),
        ...(type === 'qmove' ? { stage: e.stage } : {}),
      });
    }
  }
  return out.sort((a, b) => a.ts - b.ts);
}

/**
 * Runs `wf inbox` for the hooks. Throttled by a stamp file (default 20 s) so a burst of tool calls fetches once;
 * `sync` waits for it (prompt and stop hooks), otherwise it runs detached. Never throws, never blocks long.
 */
export function kickInbox({ root, dir, sync = false, throttleMs = 20000, now = Date.now() }) {
  if (process.env.WF_STATE_DIR && !process.env.WF_INBOX_FROM) return false; // tests never touch the network
  try {
    const stamp = join(dir, '.inbox.stamp');
    if (existsSync(stamp) && now - statSync(stamp).mtimeMs < throttleMs) return false;
    writeFileSync(stamp, String(now));
    const wf = fileURLToPath(new URL('../bin/wf.mjs', import.meta.url));
    const args = [
      wf,
      'inbox',
      ...(process.env.WF_INBOX_FROM ? ['--from', process.env.WF_INBOX_FROM] : []),
    ];
    const env = { ...process.env, WF_PUBLISH: process.env.WF_PUBLISH };
    if (sync)
      spawnSync(process.execPath, args, { cwd: root, env, timeout: 12000, stdio: 'ignore' });
    else spawn(process.execPath, args, { cwd: root, env, detached: true, stdio: 'ignore' }).unref();
    return true;
  } catch {
    return false;
  }
}

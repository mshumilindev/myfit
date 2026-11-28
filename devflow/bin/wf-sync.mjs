#!/usr/bin/env node
/**
 * SPO-639 (WF-B): node scripts/wf-sync.mjs — publish `wf report` to the task's pinned Linear comment.
 * Needs LINEAR_API_KEY in the environment (.claude/settings.local.json `env`, or a CI secret).
 * Never fails a hook: a missing key or a network error prints one line and exits 0.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { run } from './wf.mjs';
import { pullSummary, syncProgress } from '../core/wf-linear.mjs';

const ROOT = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
const dir = process.env.WF_STATE_DIR ?? join(ROOT, '.claude/state');
try {
  const state = JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8'));
  const { code, out } = run(['report'], { dir });
  if (code !== 0 || !state.task?.id) {
    console.log('wf-sync: немає активної задачі');
  } else {
    const result = await syncProgress({ task: state.task.id, report: out });
    console.log(`wf-sync: ${state.task.id} ${result}`);
    // Pull the "Widget summary" block into wf (the card shows it) when the task has none yet.
    if (!state.task.summary) {
      const text = await pullSummary({ task: state.task.id });
      if (text) console.log(run(['summary', text], { dir }).out.split('\n')[0]);
    }
  }
} catch (e) {
  console.log(`wf-sync: пропущено (${e instanceof Error ? e.message : 'помилка'})`);
}

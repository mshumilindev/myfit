#!/usr/bin/env node
/**
 * owner 02.12: a push must move the pipeline in wf at once, not at the next daemon cycle or wake (the card hung on "say cpd"
 * for minutes after a pushed commit). Started detached by .githooks/pre-push; the push itself happens right after the hook
 * exits, so the follower waits, then runs `wf wake` (which syncs the pipeline and revives the watchdog) a few times.
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
export const DELAYS_S = [6, 10, 20, 30, 60];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function follow(delays = DELAYS_S, run = defaultRun) {
  for (const s of delays) {
    await sleep(s * 1000);
    run();
  }
}
function defaultRun() {
  spawnSync(process.execPath, [join(HERE, 'wf.mjs'), 'wake'], {
    cwd: root,
    stdio: 'ignore',
    timeout: 90000,
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await follow();

#!/usr/bin/env node
/**
 * Change-only watcher for the chat (use it with the Monitor tool). Every minute it looks at the local wf state and
 * prints ONE line only when something changed or needs a nudge; while nothing changes it prints nothing, so the model
 * is not woken and no tokens are spent (owner 29.11: "if nothing changed, no request").
 *
 * Signals (one line each): CHANGED (state differs from the last look), NO-DOING (open work but nothing in progress),
 * WATCHDOG-DEAD (open work and the daemon heartbeat is gone), STALL (nothing changed for STALL_MIN with work open).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { ensureWatchdog, fingerprint, isAlive, openWork, pipelinePending } from './wf-watchdog.mjs';
import { approvalPending, unattendedItems } from '../core/wf-core.mjs';

const MINUTE = 60_000;

/** Pure decision: what to report for this look, given the previous one. Returns { line, next }. */
export function signal(prev, now, { state, alive, stallMs = 10 * MINUTE }) {
  const fp = fingerprint(JSON.stringify(state ?? null));
  const open = openWork(state);
  const doing = (state?.items ?? []).some((i) => i.status === 'doing');
  const next = { fp, since: prev && prev.fp === fp ? prev.since : now, said: prev?.said ?? {} };
  if (!prev) return { line: null, next };
  let line = null;
  // owner 30.11: a pending approval stops everything; say so every 3 minutes until the owner has answered
  const ap = state ? approvalPending(state) : [];
  if (ap.length > 0 && now - (prev.said.apAt ?? 0) >= 3 * MINUTE) {
    line = `APPROVAL-STOP ${ap.map((i) => i.id).join(', ')}: ALL work is stopped until the owner approves; present it to the owner now`;
    next.said = { ...prev.said, apAt: now };
    return { line, next };
  }
  if (ap.length > 0) next.said = { ...next.said, apAt: prev.said.apAt };
  // an auto-started item the chat has not touched is nagged EVERY 3 minutes until the chat reports (never once and then silent)
  const un = unattendedItems(state, now);
  if (un.length > 0 && now - (prev.said.unatAt ?? 0) >= 3 * MINUTE) {
    line = `UNATTENDED ${un.map((u) => u.id).join(', ')}: wf auto-started it ${un[0].minutes} min ago and the chat has not begun; do the work now and report wf note --pct`;
    next.said = { ...prev.said, unatAt: now };
    return { line, next };
  }
  if (un.length > 0) next.said = { ...next.said, unatAt: prev.said.unatAt };
  // IDLE-WORK (owner 30.11): open work with nobody touching it is nagged EVERY 2 minutes until wf changes; the chat is
  // woken by this line, so a turn that ended with an item in progress cannot stay idle. Paused and approval waits are not idle.
  const items = state?.items ?? [];
  const running = items.filter((i) => i.status === 'doing');
  const waitingOnOwner = ap.length > 0 || (running.length > 0 && running.every((i) => i.paused));
  if (
    open > 0 &&
    !waitingOnOwner &&
    un.length === 0 &&
    prev.fp === fp &&
    now - next.since >= 2 * MINUTE &&
    now - (prev.said.idleAt ?? 0) >= 2 * MINUTE
  ) {
    const who = running.map((i) => i.id).join(', ') || 'the next item';
    line = `IDLE-WORK ${who}: no wf activity for ${Math.round((now - next.since) / MINUTE)} min with ${open} open; continue now (wf note / wf done), do not end the turn`;
    next.said = { ...prev.said, idleAt: now };
    return { line, next };
  }
  if (prev.said.idleAt) next.said = { ...next.said, idleAt: prev.said.idleAt };
  if (prev.fp !== fp) {
    line = `CHANGED: ${open} open, ${doing ? 'something doing' : 'nothing doing'}`;
    next.said = { unatAt: next.said.unatAt, apAt: next.said.apAt }; // idleAt resets with the change
  } else if (open > 0 && !alive && !next.said.dead) {
    line = 'WATCHDOG-DEAD: open work but the daemon heartbeat is gone';
    next.said = { ...next.said, dead: true };
  } else if (open > 0 && !doing && !next.said.nodoing && now - next.since >= 2 * MINUTE) {
    line = 'NO-DOING: open work, nothing in progress';
    next.said = { ...next.said, nodoing: true };
  } else if (open > 0 && !next.said.stall && now - next.since >= stallMs) {
    line = `STALL: no change for ${Math.round((now - next.since) / MINUTE)} min with ${open} open`;
    next.said = { ...next.said, stall: true };
  }
  return { line, next };
}

async function main() {
  const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const dir = join(root, '.claude', 'state');
  let prev = null;
  for (;;) {
    let state = null;
    try {
      state = JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8'));
    } catch {
      /* half-written: look again next minute */
    }
    // the watcher is the second life of the daemon: dead watchdog with open work is revived at once, then reported
    if (state && !isAlive(dir)) ensureWatchdog(dir, root);
    const { line, next } = signal(prev, Date.now(), { state, alive: isAlive(dir) });
    if (line) console.log(line);
    prev = next;
    if (state && openWork(state) === 0 && pipelinePending(dir) === 0) {
      console.log('DONE: no open work');
      break;
    }
    await new Promise((r) => setTimeout(r, MINUTE));
  }
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  fileURLToPath(import.meta.url) === process.argv[1]
)
  await main();

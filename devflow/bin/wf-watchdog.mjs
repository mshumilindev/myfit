#!/usr/bin/env node
/**
 * Watchdog: the always-on guard of the wf state. It starts with every new task (and is revived by any wf command while
 * work is open) and does not stop until every category of the task is closed, whatever else is typed in the chat.
 * Every cycle it files the owner's widget queue (inbox), re-proves outdated steps (wf recheck, never two at once) and
 * publishes what changed. It keeps a heartbeat in the state directory so the widget and `wf status` can see it live.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { createHash } from 'node:crypto';
import {
  approvalPending,
  isLockedNow,
  openDevelopment,
  qaHoldingLine,
  reproveItems,
  staleItems,
  unattendedItems,
} from '../core/wf-core.mjs';
import { LOCAL_PROOF } from '../core/wf-gates.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// one cycle a minute (owner 29.11): cheap local checks only, nothing is fetched or woken when the state did not change
const CYCLE_MS = 60_000;
const RECHECK_EVERY_MS = 180_000;
const NOTE_STALE_MS = 120_000;
export const BEAT_PUBLISH_MS = 60_000;
/** Owner 30.11 (R.212): the send_later chain carries exactly this text, never prose; the answer to it is one short English line or nothing. */
export const WATCHDOG_MESSAGE = 'wf wake';

/** Open work the watchdog stays for: items still to do or in progress (locked and optional ones do not count). */
export function openWork(state) {
  if (!state?.task || !Array.isArray(state.items)) return 0;
  const reprove = reproveItems(state);
  const resumed = new Set(reprove.filter((i) => i.status === 'doing').map((i) => i.id));
  const open = state.items.filter(
    (i) =>
      (i.status === 'todo' && !i.optional && !isLockedNow(state.items, i)) || i.status === 'doing',
  );
  // owner 02.12 (R.256): an outdated step a local recheck can prove is work too; "no open work" while tests.1 waits was the lie behind the stuck NEXT card...
  // ...unless the recheck is held back by a live QA that only the owner can unblock: then nobody can do it (a resumed step counts as that same waiting)
  const real = open.filter((i) => !resumed.has(i.id));
  const held = state.qaPerItem && qaHoldingLine(state).length > 0 && real.length === 0;
  if (held) return 0;
  const stale = reprove.filter((i) => LOCAL_PROOF.has(i.id) && i.status !== 'doing');
  return open.length + stale.length;
}

/**
 * Start-of-life triage (owner 30.11): the first thing a fresh watchdog does is a short status analysis, so a restart
 * never leaves the card pretending work is running. Pure: returns lines, empty when everything is in order.
 */
export function triage(state, now = Date.now()) {
  if (!state?.task || !Array.isArray(state.items)) return [];
  const out = [];
  // a paused item waits for the owner's answer: never a stale or unattended card
  const doing = state.items.filter((i) => i.status === 'doing' && !i.paused);
  const min = (t) => Math.round((now - t) / 60000);
  const ap = approvalPending(state);
  if (ap.length)
    out.push(
      `APPROVAL-STOP ${ap.map((i) => i.id).join(', ')}: all work is stopped, show it to the owner`,
    );
  // the wake chain (send_later every minute) revives the daemon after a container restart; a stale stamp means nobody will
  try {
    const sdir =
      process.env.WF_STATE_DIR ??
      join(process.env.CLAUDE_PROJECT_DIR ?? process.cwd(), '.claude', 'state');
    const wf = join(sdir, 'wake.json');
    // a chain ended on purpose (`stop chain`, owner 02.12) leaves chain-stopped.json: do not call for it back
    if (existsSync(wf) && openWork(state) > 0 && !existsSync(join(sdir, 'chain-stopped.json'))) {
      const at = Number(JSON.parse(readFileSync(wf, 'utf8')).at) || 0;
      if (now - at > 3 * 60000)
        out.push(
          `WAKE-CHAIN DEAD ${min(at)} min: create send_later(delay_minutes 1) NOW with the message exactly "${WATCHDOG_MESSAGE}", then run wf wake`,
        );
    }
  } catch {
    /* triage never throws */
  }
  if (doing.length === 0 && openWork(state) > 0 && !ap.length)
    out.push('NOTHING DOING: open work exists, take the next item from `wf status` now');
  if (doing.length > 1) out.push(`${doing.length} DOING: keep exactly one, close or park the rest`);
  for (const i of doing) {
    const at = i.noteAt ?? i.startedAt;
    if (!at || min(at) >= STALE_CARD_MIN)
      out.push(
        `STALE DOING ${i.id}: no chat update for ${at ? min(at) + ' min' : 'ever'}, finish it (wf done) or refresh the note`,
      );
    else if (i.pct === undefined || i.pct === null)
      out.push(`NO PROGRESS ${i.id}: report wf note --pct`);
  }
  // an owner request never hangs in To do unseen (owner 30.11): do it, or close it with the commit that already shipped it
  const open = state.items.filter((i) => /^R\.\d+$/.test(i.id) && i.status === 'todo' && !i.locked);
  if (open.length)
    out.push(
      `OWNER REQUESTS OPEN ${open.map((i) => i.id).join(', ')}: do each, or if already shipped close it now: wf done <id> --evidence "commit <sha>"`,
    );
  for (const u of unattendedItems(state, now))
    out.push(
      `UNATTENDED ${u.id}: auto-started ${u.minutes} min ago, the chat has not begun the work`,
    );
  const stale = reproveItems(state);
  const local = stale.filter((i) => LOCAL_PROOF.has(i.id));
  if (local.length)
    out.push(
      `RE-VERIFY ${local.length}: wf recheck proves ${local
        .map((i) => i.id)
        .slice(0, 6)
        .join(', ')}`,
    );
  const bad = state.items.filter(
    (i) => i.status === 'blocked' && (!i.reason || i.needs === 'access'),
  );
  if (bad.length)
    out.push(
      `BLOCKED without reason or on access: ${bad.map((i) => i.id).join(', ')} (check, unblock)`,
    );
  return out;
}

/**
 * owner 02.12: a pushed head whose CI/deploy is not proven yet is open work, even when every wf item is closed or owner-gated:
 * the sync (run by the daemon and by `wf wake`) writes pipeline-state.json; a fresh file with pending steps keeps the watchdog and the chain alive.
 */
export function pipelinePending(dir, now = Date.now()) {
  try {
    const p = JSON.parse(readFileSync(join(dir, 'pipeline-state.json'), 'utf8'));
    return now - Number(p.at) < 30 * 60000 && Array.isArray(p.pending) ? p.pending.length : 0;
  } catch {
    return 0;
  }
}

/** Whether the watchdog should keep running: open work, or outdated steps a local command can still prove. */
export function shouldRun(state, dir = '') {
  return (
    openWork(state) > 0 ||
    (state?.task ? staleItems(state).length > 0 : false) ||
    (dir ? pipelinePending(dir) > 0 : false)
  );
}

/**
 * Live line for the In progress card when the chat has not reported for a while (owner 29.11: wf keeps everything in
 * progress current, whatever the chat does). It is built from the journal only, so it changes with activity, not with the clock.
 * Returns null when the chat's own note is fresh or the line would not change.
 */
const STALE_CARD_MIN = 10;

export function autoNoteText(state, journalLines, now) {
  const doing = (state?.items ?? []).filter((i) => i.status === 'doing' && !i.paused);
  if (doing.length !== 1) return null;
  const it = doing[0];
  if (it.noteAt && now - it.noteAt < NOTE_STALE_MS) return null;
  let last = null;
  for (let i = journalLines.length - 1; i >= 0 && !last; i--) {
    try {
      const e = JSON.parse(journalLines[i]);
      if (e.type && e.type !== 'note' && e.ts) last = e;
    } catch {
      /* skip a half-written line */
    }
  }
  if (!last) return null;
  const hhmm = new Date(last.ts).toISOString().slice(11, 16);
  const base = String(it.note ?? '')
    .replace(
      /^(?:(?:STALE \d+m no chat update|UNATTENDED, chat has not started) \u00b7 )?auto: last wf activity .*? UTC(?: \u00b7 |$)/,
      '',
    )
    .replace(/ \u00b7 auto: last wf activity .*? UTC$/, '')
    .trim();
  // a card whose chat has not reported for STALE_CARD_MIN says so itself, so a hanging card is never mistaken for live work
  // 5-minute steps: the mark changes rarely, so a stalled card never makes a publish every minute
  const idleMin = Math.floor((now - (it.noteAt ?? it.startedAt ?? last.ts)) / 300000) * 5;
  const unat = unattendedItems(state, now).some((u) => u.id === it.id);
  const stale = unat
    ? 'UNATTENDED, chat has not started \u00b7 '
    : idleMin >= STALE_CARD_MIN
      ? `STALE ${idleMin}m no chat update \u00b7 `
      : '';
  const live = `${stale}auto: last wf activity ${last.type}${last.item ? ' ' + last.item : ''} at ${hhmm} UTC`;
  // the live part goes first: the card cuts the line at its end, and the freshest fact must be what the owner sees
  const text = base ? `${live} \u00b7 ${base}` : live;
  const clipped = text.length > 160 ? text.slice(0, 159) + '\u2026' : text;
  return clipped === it.note ? null : { item: it.id, text: clipped };
}

/** Content fingerprint of the wf state: equal fingerprints mean there is nothing new to act on or to report. */
export function fingerprint(raw) {
  return createHash('sha1')
    .update(String(raw ?? ''))
    .digest('hex')
    .slice(0, 12);
}

export function heartbeatFile(dir) {
  return join(dir, 'watchdog.json');
}

export function isAlive(dir) {
  try {
    const { pid, ts } = JSON.parse(readFileSync(heartbeatFile(dir), 'utf8'));
    // pid 0 (finished / handover) must never count: process.kill(0, 0) signals the own process group and succeeds.
    // A live pid with a stale beat is a hung daemon: not alive either, so the next wf command or watcher revives it.
    if (!Number.isInteger(pid) || pid <= 0 || Date.now() - Number(ts) > 4 * 60_000) return false;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Starts the watchdog detached unless one is alive already or there is nothing to watch. Never throws. */
/**
 * Owner 02.12 (R.256): level-triggered reconcile. "Outdated steps exist, nothing is proving them" is a STATE, so whoever sees it
 * (the daemon every cycle, `wf wake` every minute, even when the container just restarted and the daemon is gone) starts the one
 * recheck. Idempotent: a live lock, open development or nothing locally provable means no start. Returns what it did.
 * @param {string} dir @param {string} root @param {any} state
 */
export function kickRecheck(dir, root, state) {
  if (!state || !state.task) return 'none';
  if (!reproveItems(state).some((i) => LOCAL_PROOF.has(i.id))) return 'none';
  if (openDevelopment(state).length) return 'waits-development';
  if (state.qaPerItem && qaHoldingLine(state).length) return 'waits-qa';
  try {
    const pid = Number(readFileSync(join(dir, 'recheck.lock'), 'utf8'));
    if (pid) {
      process.kill(pid, 0);
      return 'running';
    }
  } catch {
    /* no lock or its process is gone: start one */
  }
  // verifier finding: a recheck that ends with refused gates must not be restarted every wake (each is ~70 s of real tests)
  const stamp = join(dir, 'recheck-kick.json');
  try {
    if (Date.now() - Number(JSON.parse(readFileSync(stamp, 'utf8')).at) < RECHECK_EVERY_MS)
      return 'backoff';
  } catch {
    /* no stamp yet */
  }
  try {
    writeFileSync(stamp, JSON.stringify({ at: Date.now() }));
  } catch {
    /* best-effort */
  }
  spawn(process.execPath, [join(HERE, 'wf-recheck.mjs')], {
    cwd: root,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
  }).unref();
  return 'started';
}

export function ensureWatchdog(dir, root = process.cwd()) {
  try {
    if (process.env.WF_STATE_DIR || process.env.VITEST || process.env.WF_NO_WATCHDOG) return false;
    if (isAlive(dir)) return false;
    const state = JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8'));
    if (!shouldRun(state, dir)) return false;
    const p = spawn(process.execPath, [join(HERE, 'wf-watchdog.mjs')], {
      cwd: root,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    });
    p.unref();
    return true;
  } catch {
    return false;
  }
}

function writeBeat(dir, extra) {
  const tmp = `${heartbeatFile(dir)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ pid: process.pid, ts: Date.now(), ...extra }));
  renameSync(tmp, heartbeatFile(dir));
}

function logLine(dir, msg) {
  try {
    appendFileSync(join(dir, 'watchdog.log'), `${new Date().toISOString()} ${msg}\n`);
  } catch {
    /* best-effort */
  }
}

/** Starts a fresh daemon from the current sources (used when the sources changed): no gap until the next wf command. */
function respawn(root) {
  try {
    const p = spawn(process.execPath, [join(HERE, 'wf-watchdog.mjs')], {
      cwd: root,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    });
    p.unref();
  } catch {
    /* the next wf command or the watcher revives it */
  }
}

async function main() {
  const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const dir = join(root, '.claude', 'state');
  if (isAlive(dir)) return;
  // owner 30.11: a gap since the previous beat means the container (or this process) died; say so, and republish at once so the widget turns green
  let gapMin = 0;
  try {
    const prev = JSON.parse(readFileSync(heartbeatFile(dir), 'utf8'));
    if (!prev.finished && !prev.handover && Date.now() - Number(prev.ts) > 3 * 60000)
      gapMin = Math.round((Date.now() - Number(prev.ts)) / 60000);
  } catch {
    /* first start */
  }
  writeBeat(dir, { open: 0, stale: 0 });
  if (gapMin > 0) {
    logLine(
      dir,
      `RECOVERED after a ${gapMin} min gap (previous watchdog died, usually a container restart); republishing now`,
    );
    spawn(process.execPath, [join(HERE, 'wf-publish.mjs')], {
      detached: true,
      stdio: 'ignore',
    }).unref();
  }
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'])
    process.on(sig, () => {
      logLine(dir, `exit on ${sig} (killed from outside)`);
      process.exit(0);
    });
  // never die from one bad cycle (owner 29.11: the watchdog must work 24/7)
  process.on('uncaughtException', (e) => logLine(dir, `uncaught: ${e?.stack ?? e}`));
  process.on('unhandledRejection', (e) => logLine(dir, `unhandled: ${e}`));
  try {
    const st = JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8'));
    const lines = triage(st);
    writeFileSync(join(dir, 'triage.txt'), lines.join('\n') + '\n');
    logLine(dir, `start triage: ${lines.length ? lines.join(' | ') : 'in order'}`);
  } catch {
    /* best-effort */
  }
  let lastRecheck = 0;
  let lastBeatPublish = 0;
  let recheckChild = null;
  // the daemon runs the code it started with: when its own sources change it exits and the next wf command starts a fresh one
  const sources = [join(HERE, 'wf-watchdog.mjs'), join(HERE, '..', 'core', 'wf-core.mjs')];
  const stamp = () =>
    sources
      .map((f) => {
        try {
          return statSync(f).mtimeMs;
        } catch {
          return 0;
        }
      })
      .join(':');
  const bootStamp = stamp();
  for (;;) {
    if (stamp() !== bootStamp) {
      // sources changed: hand over to a fresh daemon right now instead of waiting for a wf command
      writeFileSync(heartbeatFile(dir), JSON.stringify({ pid: 0, ts: Date.now(), handover: true }));
      respawn(root);
      return;
    }
    try {
      let state = null;
      try {
        state = JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8'));
      } catch {
        /* a half-written state is read again next cycle */
      }
      if (state && !shouldRun(state, dir)) break;
      let applied = 0;
      try {
        const r = spawnSync(process.execPath, [join(HERE, 'wf.mjs'), 'inbox'], {
          cwd: root,
          encoding: 'utf8',
          env: { ...process.env, CLAUDE_PROJECT_DIR: root },
        });
        applied = Number(/(\d+) applied/.exec(r.stdout ?? '')?.[1] ?? 0);
      } catch {
        /* best-effort */
      }
      // owner 02.12 (R.252): pipeline steps (CI, deploys, Stryker) follow their GitHub runs by script
      try {
        spawnSync(process.execPath, [join(HERE, 'wf-pipeline-sync.mjs')], {
          cwd: root,
          encoding: 'utf8',
          timeout: 90000,
          env: { ...process.env, CLAUDE_PROJECT_DIR: root },
        });
      } catch {
        /* best-effort */
      }
      if (applied)
        spawn(process.execPath, [join(HERE, 'wf-publish.mjs')], {
          cwd: root,
          stdio: 'ignore',
        }).unref();
      try {
        const lines = readFileSync(join(dir, 'wf-events.jsonl'), 'utf8')
          .split('\n')
          .filter(Boolean)
          .slice(-60);
        const live = autoNoteText(state, lines, Date.now());
        if (live)
          spawnSync(
            process.execPath,
            [join(HERE, 'wf.mjs'), 'note', live.item, live.text, '--auto'],
            {
              cwd: root,
              env: { ...process.env, CLAUDE_PROJECT_DIR: root },
            },
          );
      } catch {
        /* best-effort */
      }
      const idle = !recheckChild || recheckChild.exitCode !== null;
      if (
        state &&
        idle &&
        // only what recheck can really prove here: CI and deploy steps wait for cpd and must not keep it spinning
        reproveItems(state).some((i) => LOCAL_PROOF.has(i.id)) &&
        Date.now() - lastRecheck > RECHECK_EVERY_MS
      ) {
        lastRecheck = Date.now();
        recheckChild = spawn(process.execPath, [join(HERE, 'wf-recheck.mjs')], {
          cwd: root,
          stdio: 'ignore',
          env: { ...process.env, CLAUDE_PROJECT_DIR: root },
        });
      }
      writeBeat(dir, { open: openWork(state), stale: state ? staleItems(state).length : 0 });
      // every cycle (60 s) the heartbeat goes to the widget/dashboard, so a watchdog silent for over 2 min shows itself as down
      if (Date.now() - lastBeatPublish > BEAT_PUBLISH_MS) {
        lastBeatPublish = Date.now();
        spawn(process.execPath, [join(HERE, 'wf-publish.mjs')], {
          cwd: root,
          stdio: 'ignore',
        }).unref();
      }
    } catch (e) {
      logLine(dir, `cycle: ${e?.stack ?? e}`);
    }
    await new Promise((r) => setTimeout(r, CYCLE_MS));
  }
  try {
    writeFileSync(heartbeatFile(dir), JSON.stringify({ pid: 0, ts: Date.now(), finished: true }));
  } catch {
    /* best-effort */
  }
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  fileURLToPath(import.meta.url) === process.argv[1]
)
  await main();

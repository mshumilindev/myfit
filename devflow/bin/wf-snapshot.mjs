#!/usr/bin/env node
/**
 * Builds one JSON document describing the live wf state: tasks, blocks, ETA range, last events.
 * `node devflow/bin/wf-snapshot.mjs > snapshot.json` feeds the Progress panel and the wf-state publisher.
 * Always English; paths come from devflow.config.json.
 */
import { CPD_TTL_MS, cpdAt } from '../core/wf-cpd.mjs';
import { LOCAL_PROOF } from '../core/wf-gates.mjs';
import { evidenceRule } from '../core/wf-enforce.mjs';
import { wfp } from '../core/wf-intake.mjs';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import {
  cleanSummary,
  CHAT_RE,
  stageList,
  stageBaseOf,
  guessStage,
  isLockedNow,
  laneOf,
  nextItem,
  reduce,
} from '../core/wf-core.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFIG = JSON.parse(readFileSync(join(HERE, '..', 'devflow.config.json'), 'utf8'));
const WINDOW_MS = 60 * 60 * 1000;
const MIN_SAMPLES = 3;
// A gap longer than this is idle time (waiting for the owner, a deploy), not working pace.
const MAX_GAP_MIN = 15;

function readFirst(root, name) {
  for (const dir of [CONFIG.stateDir, CONFIG.mirrorDir]) {
    try {
      return readFileSync(join(root, dir, name), 'utf8');
    } catch {
      /* next location */
    }
  }
  return null;
}

const parseJournal = (text) =>
  (text ?? '')
    .split('\n')
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter((e) => e && typeof e.ts === 'number');

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

/** Minutes per finished item from the gaps between consecutive `done` events in the last hour. */
/** This run's owner queue: owner requests (not QA, not locked) that are open or were finished within the last hour. */
export function runOf(items, now = Date.now()) {
  const mine = items.filter(
    (i) =>
      (i.from === 'owner' ||
        i.kind === 'extra' ||
        /^R\.\d+$/.test(String(i.id ?? '')) || // every R.n is an owner request, whatever its text says (R.191 starts with "Spike:")
        /^Owner request/i.test(String(i.text ?? ''))) &&
      !i.qaOf &&
      !i.locked &&
      !(i.status === 'skipped') &&
      (i.status !== 'done' || (typeof i.doneAt === 'number' && now - i.doneAt < 3600_000)),
  );
  const open = mine.filter((i) => i.status !== 'done' || i.reverify);
  const done = mine.length - open.length;
  const up = open.find((i) => i.status === 'todo');
  return {
    done,
    total: mine.length,
    up: up ? `${up.id} ${String(up.text ?? '').slice(0, 80)}`.trim() : '',
  };
}

/**
 * Owner 01.12 (R.223): the plan behind the In progress card. It is derived from the wf state on every snapshot, so it is
 * re-scanned all the time and cannot hold a duplicate: every step the chat can do alone (open, not locked, not waiting
 * for cpd or for the owner), plus steps that must be proven again, in the order the work flows.
 */
// Everything the chat can supply itself, so any other refusal of `wf done` means the step needs the owner (R.230)
const PROBE_EVIDENCE =
  'interaction role table risk register regression plan baseline live screenshot verifier PASS';
const needsOwnerProof = (i) => evidenceRule(i, { type: 'done', evidence: PROBE_EVIDENCE }) !== null;

/** Owner 01.12: Tests and the Quality gate wait until every QA step is done; only a QA step still to do holds them; once nothing else can be done (the rest waits for cpd or the owner) they show in Next. */
export function qaUnfinished(items) {
  return items.some(
    (i) =>
      /^(qa|dq)\./.test(String(i.id)) &&
      ['todo', 'doing'].includes(i.status) &&
      !i.locked &&
      !i.optional,
  );
}
const HELD_STAGES = ['Tests', 'Quality gate'];

// The wf state behind the snapshot being built: the plan asks the real reducer whether a step could be closed right now.
let SNAP_STATE = null;
/**
 * Owner 01.12 (R.235): the plan never keeps its own copy of the rules. A step is in the plan only when `wf done` itself
 * would accept it now: the same reducer runs a dry `done` with evidence the chat can supply; any refusal (order, QA hold,
 * lock, cpd-only proof, missing owner input) keeps the step out.
 */
export function canDoNow(items, id, ctx = SNAP_STATE) {
  try {
    reduce(
      { ...(ctx ?? {}), items: items.map((i) => ({ ...i })) },
      { type: 'done', ts: Date.now(), item: id, evidence: PROBE_EVIDENCE },
    );
    return true;
  } catch {
    return false;
  }
}

export function planOf(items, stale = new Set()) {
  const seen = new Set();
  const steps = [];
  const heldByQa = qaUnfinished(items);
  const stages = stageList(items.map((i) => ({ ...i, stage: stageOf(i) })));
  for (const st of stages) {
    if (NEEDS_CPD.has(stageBaseOf(st))) continue;
    if (heldByQa && HELD_STAGES.includes(stageBaseOf(st))) continue;
    for (const i of items) {
      if (
        stageOf(i) !== st ||
        seen.has(i.id) ||
        i.locked ||
        i.optional ||
        i.paused ||
        i.needsApproval
      )
        continue;
      // a step that has to be proven again only counts when a local command can do it; the rest waits for the pushed commit (cpd)
      const again =
        i.status === 'done' && (stale.has(i.id) || i.reverify === true) && LOCAL_PROOF.has(i.id);
      if (!(i.status === 'todo' || again) || needsOwnerProof(i)) continue;
      if (!canDoNow(items, i.id)) continue;
      seen.add(i.id);
      steps.push({ id: clip(i.id, 20), stage: clip(st, 40), text: clip(i.text ?? '', 80) });
    }
  }
  return { total: steps.length, steps: steps.slice(0, 6) };
}

export function paceOf(events, now) {
  const stamps = events
    .filter((e) => e.type === 'done' && now - e.ts <= WINDOW_MS)
    .map((e) => e.ts)
    .sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < stamps.length; i += 1) {
    const gap = (stamps[i] - stamps[i - 1]) / 60000;
    if (gap <= MAX_GAP_MIN) gaps.push(gap);
  }
  if (gaps.length < MIN_SAMPLES) return null;
  const sorted = gaps.sort((a, b) => a - b);
  return {
    samples: gaps.length,
    median: quantile(sorted, 0.5),
    low: quantile(sorted, 0.25),
    high: quantile(sorted, 0.75),
    lastDoneAt: stamps[stamps.length - 1],
  };
}

const fmt = (m) =>
  m >= 60
    ? `${Math.floor(m / 60)} h ${Math.round(m % 60)} min`
    : `${Math.max(1, Math.round(m))} min`;

/** Remaining time for the items the agent can still finish (todo + doing); blocked ones are named, not counted. */
export function etaOf(items, pace, now) {
  const workable = items.filter((i) => i.status === 'todo' || i.status === 'doing').length;
  const blocked = items.filter((i) => i.status === 'blocked').length;
  if (workable === 0 && blocked === 0) return null;
  if (workable === 0) return `Waiting on ${blocked} blocked`;
  if (!pace) return 'Est. n/a (needs 3+ finished items in the last hour)';
  const sinceLast = Math.max(0, (now - pace.lastDoneAt) / 60000);
  const lo = Math.max(1, workable * pace.low - sinceLast);
  const hi = Math.max(lo, workable * pace.high - sinceLast);
  const range = Math.round(lo) === Math.round(hi) ? `≈ ${fmt(lo)}` : `≈ ${fmt(lo)}–${fmt(hi)}`;
  return `${range} left${blocked ? ` · ${blocked} blocked` : ''}`;
}

const STAGE_PURPOSE = {
  Spike: 'Research step: find out what exists and decide the approach before anything is designed.',
  Design: 'Design step: real screens and components approved before code is written.',
  'Design QA':
    'Design QA step: pixel screenshots of the real build compared with the approved designs, fixed and re-run until an independent verifier says 100%.',
  'Development QA':
    'Development QA step: the change is exercised on the live app with screenshots, defects fixed and the run repeated until an independent verifier says 100%.',
  Risk: 'Risk step: list every place the change can break and how it will be detected.',
  Plan: 'Plan step: the detailed development plan the code follows.',
  Development: 'Build step: the actual change, in small commits.',
  Tests: 'Test step: proves the change works and nothing that worked broke.',
  'Quality gate':
    'Quality gate step: every local check (lint, format, types, ratchets, audits, mutation) must be green before push.',
  CI: 'CI step: the pipeline on the pushed commit must be green.',
  'Deploy test': 'Deploy step: the build goes to the test environment and is checked there.',
  'Deploy prod': 'Deploy step: the build goes to production after test is green.',
  Legal: 'Legal step: consent, policy and data-register changes that the change requires.',
};

/** What the step is, what is expected from it and whether it still has to be done (shown in the widget and dashboard). */
export function aboutOf(i, stale) {
  const stage = stageOf(i);
  const purpose = STAGE_PURPOSE[stage] ?? '';
  const proof = i.evidence ? ` Proof: ${noCanvasUrl(i.evidence)}` : '';
  let state;
  if (i.status === 'done' && i.reverify === true)
    state = `Being verified again (owner request): its Development QA and Design QA run once more with their tools, and this step is done again only when each gives a new proof.${proof}`;
  else if (i.status === 'done')
    state = stale
      ? `Done earlier, but later work was added after it, so it must be run again before it counts.${proof}`
      : `Finished${i.reused ? ` (earlier run reused: ${i.reused})` : ''}.${proof}`;
  else if (i.status === 'doing') state = 'In progress now.';
  else if (i.status === 'todo' && i.locked && i.lockedNow)
    state =
      'Locked (bud): starts only when all other work is closed. It is not counted in the progress until it unlocks.';
  else if (i.status === 'blocked')
    state = `Blocked: needs ${i.needs ?? 'a decision'}${i.reason ? ` (${i.reason})` : ''}. Only the owner can unblock it.`;
  else if (i.status === 'skipped')
    state = i.na
      ? `Not needed for this task${i.reason ? `: ${i.reason}` : ''}. Counts as done.`
      : `Skipped${i.reason ? `: ${i.reason}` : ''}. Still wanted: it does not count as done until it is reopened (wf unskip) or marked not needed (wf na).`;
  else
    state =
      'Not started. It is part of the plan, so it has to be done (or skipped with a reason) before the task is complete.';
  // the link is only ever the "Copy design link" button, never text (owner 29.11): strip every canvas URL from the words
  return noCanvasUrl(`${purpose} ${state}`).slice(0, 420);
}

/** Stages that only prove older work: anything done there before a later `add` no longer covers the whole task. */
const DOWNSTREAM = new Set([
  'Development QA',
  'Tests',
  'Quality gate',
  'CI',
  'Deploy test',
  'Deploy prod',
]);

/** Ids of downstream items that were finished before new (non-downstream) items were added. */
export function staleIds(items, events) {
  const stageById = new Map(items.map((i) => [i.id, stageOf(i)]));
  const lastAdd = Math.max(
    0,
    ...events
      // same rule as the wf core: a new step AND a finished development step change the code under downstream proofs
      .filter(
        (e) =>
          (e.type === 'add' || e.type === 'done') && !DOWNSTREAM.has(stageById.get(e.item) ?? ''),
      )
      .map((e) => e.ts ?? 0),
  );
  const out = new Set();
  for (const i of items) {
    if (
      i.status !== 'done' ||
      !DOWNSTREAM.has(stageOf(i)) ||
      typeof i.qaOf === 'string' ||
      stageOf(i) === 'Development QA'
    )
      continue;
    // the item's own `doneAt` (kept by the reducer) wins over the journal, which also logs re-runs
    const doneTs =
      i.doneAt ?? [...events].reverse().find((e) => e.type === 'done' && e.item === i.id)?.ts;
    if (i.outdated === true || (doneTs !== undefined && doneTs < lastAdd)) out.add(i.id);
  }
  return out;
}

const NEEDS_CPD = new Set(['CI', 'Deploy test', 'Deploy prod']);
/**
 * A done step that went outdated and whose note says only a pushed CI/deploy run can prove it again ("Needs cpd"): wf never starts it,
 * so the card must not offer it as work with a Copy prompt button (owner 01.12, R.239): it requires the owner's cpd word.
 */
export const needsCpdProof = (i, stale = null) =>
  i?.status === 'done' &&
  (/\bneeds cpd\b/i.test(String(i.reason ?? '')) ||
    // R.256: a CI-only gate (pushed-commit proof) outdated by new local commits can be re-proved only by cpd, never "next"
    (stale instanceof Set && stale.has(i.id) && !LOCAL_PROOF.has(i.id) && /^gate\./.test(i.id)));

/**
 * The one next step of a task, in stage order, plus the prompt that makes Claude do it.
 * Work first (anything open before CI/Deploy), then `cpd` (the owner's word), then owner-blocked steps, then wrap-up.
 * @param {string} task @param {any[]} items @param {Set<string>} stale
 */
/** The step wf itself would start next (same rules as `wf status`), or null when nothing is open. */
function pickNext(task, allItems) {
  try {
    const qaPerItem = allItems.some((i) => i.qaOf);
    return (
      nextItem({ task: { id: task }, items: allItems, parked: [], stall: 0, qaPerItem }) ?? null
    );
  } catch {
    return null;
  }
}

const gateOpen = (i, stale) =>
  i.status === 'todo' || (i.status === 'done' && (stale.has(i.id) || i.reverify === true));

/** Owner 01.12: a stage with several open steps (Quality gate, Tests, ...) also offers one prompt that does them all in order. */
function allAtOnce(task, st, items, stale) {
  const base = stageBaseOf(st);
  if (NEEDS_CPD.has(base)) return {};
  const open = items.filter(
    (i) =>
      stageBaseOf(stageOf(i)) === base &&
      gateOpen(i, stale) &&
      !i.optional &&
      !needsCpdProof(i, stale),
  );
  if (open.length < 2) return {};
  return {
    promptAll: `${wfp('stage', task)}${task}: run ALL open ${base} steps now, one after another without stopping: ${open.map((g) => g.id).join(', ')}. Do each, prove it with wf done <id> --evidence "<command|file|link>", then continue with the next open step. Do not stop or ask for confirmation; skip anything blocked on cpd and name it at the end.`,
    labelAll: `Run all ${open.length} ${base} steps`,
  };
}

const base0 = (st) => stageBaseOf(st);

export function nextStepOf(task, allItems, stale, pick = null) {
  // owner 30.11 (live screenshot): an item that waits for the owner (paused question or approval) has its own card and is
  // never "what is being done right now" nor the next step: the in-progress card must not show it a second time
  const waits = (i) => i.status === 'doing' && (i.paused || i.needsApproval);
  const items = allItems.filter((i) => !waits(i));
  if (pick && waits(pick)) pick = null;
  // what is being done right now wins over what comes next, with its live description
  const cur = items.find((i) => i.status === 'doing');
  if (cur) {
    return {
      kind: 'doing',
      stage: clip(stageOf(cur), 40),
      id: clip(cur.id, 20),
      // a short title: the long description belongs to the live note
      label: clipDots(`${cur.id} ${cur.text ?? ''}`, 120),
      note: clip(cur.note ?? '', 160),
      prompt: `${wfp('cont', cur.id)}${task}: step ${cur.id} (${clip(cur.text, 120)}) is in progress${cur.note ? `: ${clip(cur.note, 160)}` : ''}. Continue it, prove it with wf done ${cur.id} --evidence "<command|file|link>", then take the next open step. Do not stop or ask for confirmation.`,
    };
  }
  // the card shows exactly what wf itself would start (technical debt first, new designs last): the same pick as `wf status`
  if (pick && !NEEDS_CPD.has(stageBaseOf(stageOf(pick))) && !needsCpdProof(pick, stale)) {
    const st = stageOf(pick);
    const { promptAll, labelAll } = allAtOnce(task, st, items, stale);
    return {
      ...(promptAll ? { promptAll, labelAll } : {}),
      kind: 'work',
      stage: clip(st, 40),
      id: clip(pick.id, 20),
      label: clip(`${st}: ${pick.id} ${pick.text ?? ''}`, 200),
      prompt: `${wfp('step', pick.id)}${task}: do the next step now. Stage ${st}, step ${pick.id}: ${clip(pick.text, 160)}. Do it, prove it with wf done ${pick.id} --evidence "<command|file|link>", then take the next open step. Do not stop or ask for confirmation; skip anything blocked on cpd and name it at the end.`,
    };
  }
  const open = (i) =>
    i.status === 'todo' ||
    i.status === 'doing' ||
    (i.status === 'done' && (stale.has(i.id) || i.reverify === true));
  const stages = stageList(items.map((i) => ({ ...i, stage: stageOf(i) })));
  for (const st of stages) {
    const its = items.filter((i) => stageOf(i) === st);
    // steps only a cpd run can re-prove go last: an ordinary open step of the stage is offered first (R.239)
    const cand = [
      ...its.filter((i) => i.status === 'doing'),
      ...its.filter((i) => i.status !== 'doing' && open(i) && !needsCpdProof(i, stale)),
      ...its.filter((i) => i.status !== 'doing' && open(i) && needsCpdProof(i, stale)),
    ];
    const cpdBlocked = its.some((i) => i.status === 'blocked' && i.needs === 'cpd');
    // a stage whose every open step can only be re-proven by a cpd run is a cpd step too (R.239)
    const cpdOnly = cand.length > 0 && cand.every((c) => needsCpdProof(c, stale));
    if ((NEEDS_CPD.has(stageBaseOf(st)) && (cand.length || cpdBlocked)) || cpdOnly) {
      const first = cand[0] ?? its.find((i) => i.status === 'blocked');
      return {
        kind: 'cpd',
        stage: clip(st, 40),
        id: clip(first.id, 20),
        label: clip(`${st}: say cpd (push + deploy), ${first.text ?? ''}`, 200),
        prompt: 'cpd',
        // after a cpd the steps are proven one by one, in order (owner 01.12)
        promptAll: `${wfp('cpdsteps', task)}${task}: prove the push and deploy steps in order, each with its run id: ${its
          .filter((i) => i.status !== 'skipped')
          .map((i) => i.id)
          .join(
            ', ',
          )}. Use wf done <id> --evidence "run <run id> ..." for each, one after another, and name anything still red.`,
        labelAll: `Prove ${base0(st)} steps in order`,
      };
    }
    if (cand.length) {
      const it = cand[0];
      const all = allAtOnce(task, st, items, stale);
      return {
        ...(all.promptAll ? all : {}),
        kind: 'work',
        stage: clip(st, 40),
        id: clip(it.id, 20),
        label: clip(`${st}: ${it.id} ${it.text ?? ''}`, 200),
        prompt: `${wfp('step', it.id)}${task}: do the next step now. Stage ${st}, step ${it.id}: ${clip(it.text, 160)}. Do it, prove it with wf done ${it.id} --evidence "<command|file|link>", then take the next open step. Do not stop or ask for confirmation; skip anything blocked on cpd and name it at the end.`,
      };
    }
  }
  const blocked = items.find((i) => i.status === 'blocked');
  if (blocked)
    return {
      kind: 'owner',
      stage: clip(stageOf(blocked), 40),
      id: clip(blocked.id, 20),
      label: clip(`Blocked: ${blocked.id} waits on ${blocked.needs ?? '?'}`, 200),
      prompt: `${wfp('blocked', blocked.id)}${task}: step ${blocked.id} (${clip(blocked.text, 120)}) is blocked, waiting on ${blocked.needs ?? '?'}${blocked.reason ? `: ${clip(blocked.reason, 160)}` : ''}. Find a way around it yourself; if it truly needs me, tell me the one thing to do.`,
    };
  return {
    kind: 'complete',
    stage: '',
    id: '',
    label: 'Everything is done: verify the acceptance criteria and close the task',
    prompt: `${wfp('finish', task)}${task}: every step is done. Verify each acceptance criterion with its evidence, update Linear (status, [x] with proof, comment), and list any branch that can be deleted. Read-only for production.`,
  };
}

export function summarize(
  task,
  allItems,
  active,
  pace,
  now,
  events,
  title = '',
  summary = '',
  questions = [],
  chat = '',
) {
  // conditional steps (e.g. a functions deploy) stay hidden and uncounted until `wf need <id>` makes them part of the task
  const items = allItems.filter((i) => !(i.optional && i.status === 'todo'));
  const stale = staleIds(items, events);
  // "bud" items wait for 100% of the rest: they are never the next step and are counted apart
  const waiting = new Set(items.filter((i) => isLockedNow(items, i)).map((i) => i.id));
  const n = (s) => items.filter((i) => i.status === s).length;
  // A downstream item (tests, CI, deploy) done before later work was added must be re-run: it is not progress.
  // (a blocked step is not in the done count, so it is not subtracted again: the widget showed 2 fewer than `wf status`)
  const rerun = items.filter((i) => i.status === 'done' && stale.has(i.id)).length;
  // a finished step the owner asked to verify again is not progress until its new proof lands
  const reverifying = items.filter(
    (i) => i.status === 'done' && i.reverify === true && !stale.has(i.id),
  ).length;
  // a skipped step is not needed for this task: it counts as finished
  // a waiting locked (bud) item is not part of the progress until it unlocks (owner 29.11)
  const counted = items.length - waiting.size;
  const done =
    n('done') - rerun - reverifying + items.filter((i) => i.status === 'skipped' && i.na).length;
  const cur = items.find((i) => i.status === 'doing');
  const since = cur
    ? ([...events].reverse().find((e) => e.type === 'doing' && e.item === cur.id)?.ts ?? null)
    : null;
  return {
    task,
    title,
    summary: cleanSummary(summary),
    chat: typeof chat === 'string' && CHAT_RE.test(chat) ? chat : '',
    active,
    pct: Math.round((done / Math.max(1, counted)) * 100),
    done,
    rerun,
    reverifying,
    total: counted,
    doing: n('doing'),
    blocked: n('blocked'),
    skipped: n('skipped'),
    todo: n('todo'),
    now: cur ? `${cur.id} ${cur.text ?? ''}`.trim() : null,
    nowSince: since,
    locked: waiting.size,
    queued: items.filter((i) => i.from === 'owner' && i.status === 'todo').length,
    next: (() => {
      const held = qaUnfinished(items);
      const pick = pickNext(task, allItems);
      return nextStepOf(
        task,
        items.filter(
          (i) => !waiting.has(i.id) && !(held && HELD_STAGES.includes(stageBaseOf(stageOf(i)))),
        ),
        stale,
        pick && held && HELD_STAGES.includes(stageBaseOf(stageOf(pick))) ? null : pick,
      );
    })(),
    // the owner's run (owner 29.11): his open requests plus those finished in the last hour, e.g. 2/4, and what is up next
    run: (() => {
      const r = runOf(items);
      const plan = planOf(items, stale);
      // with no owner request waiting, the "Up next" line shows the plan: how many steps are left that need no prompt from the owner
      if (!r.up && plan.total)
        r.up = `plan of ${plan.total} step${plan.total === 1 ? '' : 's'}: ${plan.steps
          .slice(0, 3)
          .map((x) => x.id)
          .join(', ')}${plan.total > 3 ? ' \u2026' : ''}`;
      // owner 01.12 (R.227): the counter next to IN PROGRESS counts this run: what was finished in the last hour, what is in
      // progress now and every step still in the plan, so it is never a stale "5/6" while 17 steps wait
      const now = Date.now();
      const doneRecent = items.filter(
        (i) =>
          i.status === 'done' &&
          !i.locked &&
          typeof i.doneAt === 'number' &&
          now - i.doneAt < 3600_000,
      ).length;
      const doingNow = items.filter((i) => i.status === 'doing').length;
      return { ...r, done: doneRecent, total: doneRecent + doingNow + plan.total, plan };
    })(),
    // every step in progress gets its own card with its live note
    // an item waiting for the owner's approval is not "in progress": it shows only as the orange approval card (owner 30.11)
    doingCards: items
      .filter((i) => i.status === 'doing' && !i.needsApproval && !i.paused)
      .slice(0, 6)
      .map((i) => ({
        id: clip(i.id, 20),
        stage: clip(stageOf(i), 40),
        label: clipDots(`${i.id} ${i.text ?? ''}`, 120),
        note: clip(i.note ?? '', 160),
        ...(i.paused
          ? { paused: true, pausedReason: clip(String(i.paused.reason ?? ''), 160) }
          : {}),
        pct: typeof i.pct === 'number' ? i.pct : -1,
        noteAt: Number(i.noteAt ?? 0),
      })),
    // open questions for the owner (answered ones stay for the session, newest last, capped)
    questions: questions.slice(-12).map((q) => ({
      id: clip(q.id, 20),
      text: clip(q.text, 400),
      status: q.status === 'answered' || q.status === 'dismissed' ? q.status : 'open',
      ...(Array.isArray(q.options) && q.options.length
        ? { options: q.options.slice(0, 4).map((o) => clip(o, 60)) }
        : {}),
      ...(q.item ? { item: clip(q.item, 40) } : {}),
      ...(q.answer ? { answer: clip(q.answer, 400) } : {}),
      askedAt: Number(q.askedAt ?? 0),
    })),
    eta: etaOf(items, pace, now),
    blocks: items.map((i) => ({
      id: i.id,
      text: i.text ?? '',
      status: i.status,
      why:
        i.status === 'blocked'
          ? `Waiting on: ${i.needs ?? '?'}${i.reason ? ` · ${i.reason}` : ''}`
          : (i.reason ?? ''),
      evidence: noCanvasUrl(i.evidence ?? ''),
      stage: stageOf(i) === 'Development · Later' ? 'Later' : stageOf(i),
      ...(stageOf(i) === 'Later' || stageOf(i) === 'Development · Later'
        ? { lane: laneOf(i) ?? 'Development' }
        : {}),
      // a step waiting for the owner's cpd is outdated too: it is run again by cpd (owner 29.11)
      stale: stale.has(i.id) || (i.status === 'blocked' && i.needs === 'cpd'),
      ...(i.status === 'done' && i.reverify === true
        ? {
            reverify: true,
            ...(typeof i.reverifyAt === 'number' ? { reverifyAt: i.reverifyAt } : {}),
          }
        : {}),
      ...(i.paused ? { paused: true, pausedReason: String(i.paused.reason ?? '') } : {}),
      ...(i.needsApproval && i.status !== 'skipped'
        ? { approval: true, approvalReason: String(i.needsApproval.reason ?? '') }
        : {}),
      // what the Re-run button does: a local command can prove it again (recheck), or only a real cpd run can
      ...(stale.has(i.id) || i.status === 'blocked'
        ? { rerun: LOCAL_PROOF.has(i.id) ? 'recheck' : 'cpd' }
        : {}),
      ...(i.from === 'owner' ? { from: 'owner' } : {}),
      ...(i.na ? { na: true } : {}),
      ...(i.locked ? { locked: true, lockedNow: waiting.has(i.id) } : {}),
      ...(i.note ? { note: clip(i.note, 160) } : {}),
      // a Design QA square opens the canvas of its own design square (owner 29.11), never a search in the chat
      ...(canvasOf(items, i) ? { canvas: clip(canvasOf(items, i), 300) } : {}),
      ...(i.amends ? { amends: clip(String(i.amends), 20) } : {}),
      ...(i.clientId ? { cid: String(i.clientId).slice(0, 40) } : {}),
      about: aboutOf({ ...i, lockedNow: waiting.has(i.id) }, stale.has(i.id)),
    })),
  };
}

const STALL_MIN = Number(CONFIG.stallMinutes ?? 15);
const clip = (v, n = 80) => String(v ?? '').slice(0, n);
/** Cut at a word boundary with an ellipsis, never mid-word. */
const clipDots = (v, n) => {
  const t = String(v ?? '');
  if (t.length <= n) return t;
  const cut = t.slice(0, n - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), n - 20)).trimEnd()}…`;
};

/**
 * Feed, session summary and stall verdict from the journal (ids, kinds and times only; texts come from the items).
 * @param {any[]} events @param {any[]} items @param {number} now
 */
export function insightsOf(events, items, now, pipeline = []) {
  const real = events.filter((e) => e.type !== 'heartbeat');
  const text = new Map(items.map((i) => [i.id, clip(i.text)]));
  const byClient = new Map(items.filter((i) => i.clientId).map((i) => [i.clientId, i]));
  const changes = real
    .slice(-25)
    .reverse()
    .map((e) => {
      // the owner's queue entries: show them as "queued Q.n" with the item's text
      const q = e.type === 'enqueue' ? byClient.get(e.ref) : undefined;
      const id = q ? q.id : e.item;
      return {
        ts: e.ts,
        type: q ? 'queued' : clip(e.type, 12),
        item: clip(id, 12),
        text: text.get(id) ?? '',
      };
    });
  const since = now - 24 * 3600000;
  const recent = real.filter((e) => e.ts >= since);
  const count = (t) => recent.filter((e) => e.type === t).length;
  /** minutes from start of work (doing, else add) to done, per item */
  const spans = [];
  for (const d of recent.filter((e) => e.type === 'done' && e.item)) {
    const start = [...real]
      .reverse()
      .find((e) => e.item === d.item && e.ts <= d.ts && (e.type === 'doing' || e.type === 'add'));
    if (start)
      spans.push({
        item: clip(d.item, 12),
        text: text.get(d.item) ?? '',
        min: Math.max(0, Math.round((d.ts - start.ts) / 60000)),
      });
  }
  spans.sort((a, b) => b.min - a.min);
  const avg = spans.length ? Math.round(spans.reduce((n, x) => n + x.min, 0) / spans.length) : 0;
  const lastMoveAt = real.length ? real[real.length - 1].ts : 0;
  const open = items.filter((i) => i.status === 'todo' || i.status === 'doing');
  // owner 02.12 (R.250): a running cpd phase (push, CI, deploy) is progress, never a stall
  const running = (pipeline ?? []).filter((p) => p.state === 'running').map((p) => p.stage);
  const stalled =
    open.length > 0 &&
    running.length === 0 &&
    lastMoveAt > 0 &&
    now - lastMoveAt > STALL_MIN * 60000;
  return {
    changes,
    session: {
      added: count('add'),
      done: count('done'),
      skipped: count('skip'),
      blocked: count('block'),
      avgMin: avg,
      slowest: spans.slice(0, 5),
    },
    lastMoveAt,
    stalled,
    running,
    stallMinutes: STALL_MIN,
  };
}

const git = (root, args) => {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
};

export const stageOf = guessStage;

/** Linear status per task id, cached in the state dir (`linear-status.json`); missing file means "unknown". */
export function linearCache(root) {
  try {
    return JSON.parse(readFileSync(join(root, CONFIG.stateDir, 'linear-status.json'), 'utf8'));
  } catch {
    return {};
  }
}

/** Decides dev / stale from Linear first (the source of truth for "still in development"), then from commit age. */
export function classifyBranch(b, linear, now = Date.now()) {
  const id = new RegExp(CONFIG.taskPattern.replace(/^\^|\$$/g, ''), 'i').exec(
    `${b.name} ${b.subject}`,
  )?.[0];
  const hit = id ? linear[id.toUpperCase()] : null;
  if (!hit) return { ...b, kind: kindByAge(b.date, now) };
  const closed = hit.type === 'completed' || hit.type === 'canceled';
  const active = hit.type === 'started';
  const kind = closed ? 'stale' : active ? 'dev' : kindByAge(b.date, now);
  return { ...b, kind, subject: `[${hit.status}] ${b.subject}` };
}

/** A work branch with no commits for a week is not "in development": it is an old branch to review and delete. */
export function kindByAge(date, now = Date.now()) {
  const t = Date.parse(date);
  return Number.isFinite(t) && now - t > 7 * 86400000 ? 'stale' : 'dev';
}

/** Local branches that matter: ready-for-cpd/* (waiting for cpd), current/other work branches, and unpushed commits on main. */
export function branchesOf(root) {
  const out = [];
  const cur = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const lines = git(root, [
    'for-each-ref',
    '--format=%(refname:short)\t%(contents:subject)\t%(committerdate:iso-strict)',
    'refs/heads',
  ]).split('\n');
  for (const line of lines) {
    const [name, subject = '', date = ''] = line.split('\t');
    if (!name) continue;
    const ahead = Number(git(root, ['rev-list', '--count', `origin/main..${name}`])) || 0;
    if (name === 'main') {
      if (ahead > 0)
        out.push({
          name: 'main',
          kind: 'cpd',
          ahead,
          subject: 'unpushed commits, waiting for cpd',
          date,
        });
      continue;
    }
    if (name.startsWith('ready-for-cpd/')) out.push({ name, kind: 'cpd', ahead, subject, date });
    else if (ahead > 0 || name === cur)
      out.push({ name, kind: name === cur ? 'dev' : kindByAge(date), ahead, subject, date });
  }
  return out;
}

/**
 * owner 02.12: a snapshot must be ready in seconds (the widget budget is 10 s end to end). GitHub answers (remote branches,
 * pipeline runs) are the slow part (about 15 s together), so they are cached on disk and refreshed at most every `ttlMs`.
 */
export function cachedJson(root, name, ttlMs, compute) {
  const file = join(root, '.claude', 'state', `snapshot-cache-${name}.json`);
  try {
    const c = JSON.parse(readFileSync(file, 'utf8'));
    if (Date.now() - Number(c.at) < ttlMs) return c.value;
  } catch {
    /* no cache yet */
  }
  const value = compute();
  try {
    writeFileSync(file, JSON.stringify({ at: Date.now(), value }));
  } catch {
    /* best effort */
  }
  return value;
}

/** Branches pushed to GitHub (any chat), merged with the local ones. Best effort via gh, refreshed at most every 5 minutes. */
export function withRemoteBranches(root, local) {
  const out = [...local];
  let extra = [];
  try {
    // a failed GitHub call throws inside compute, so a failure is never cached as "no branches"
    extra = cachedJson(root, 'remote-branches', 300000, () => remoteBranchesOnly(root, local));
  } catch {
    /* gh unavailable: local branches only */
  }
  for (const b of extra) if (!out.some((x) => x.name === b.name)) out.push(b);
  return out;
}

function remoteBranchesOnly(root, local) {
  const out = [...local];
  {
    const remote = git(root, ['config', '--get', 'remote.origin.url']);
    const m = /github\.com[:/]([^/]+\/[^/.]+)/.exec(remote);
    if (!m) return [];
    const api = (path) =>
      JSON.parse(
        execFileSync('gh', ['api', path], {
          cwd: root,
          encoding: 'utf8',
          timeout: 15000,
          stdio: ['ignore', 'pipe', 'ignore'],
        }),
      );
    for (const b of api(`repos/${m[1]}/branches?per_page=100`)) {
      if (
        b.name === 'main' ||
        b.name === 'wf-state' ||
        b.name.startsWith('dependabot/') ||
        out.some((x) => x.name === b.name)
      )
        continue;
      const c = api(`repos/${m[1]}/compare/main...${encodeURIComponent(b.name)}`);
      if (!c.ahead_by) continue;
      out.push({
        name: b.name,
        kind: b.name.startsWith('ready-for-cpd/')
          ? 'cpd'
          : kindByAge(c.commits?.at(-1)?.commit?.committer?.date ?? ''),
        ahead: c.ahead_by,
        subject: `${c.commits?.at(-1)?.commit?.message?.split('\n')[0] ?? ''} (on GitHub)`,
        date: c.commits?.at(-1)?.commit?.committer?.date ?? '',
      });
    }
  }
  return out.slice(local.length);
}

/** The newest CI run that belongs to this branch: a push or pull_request run of exactly its HEAD commit (scheduled and manual runs never count). */
export function ciRunForHead(runs, headSha) {
  if (!headSha) return null;
  return (
    (runs ?? []).find(
      (r) => r.head_sha === headSha && (r.event === 'push' || r.event === 'pull_request'),
    ) ?? null
  );
}

/** Pipeline stages from GitHub Actions (best effort; empty when gh is unavailable). */
export function pipelineOf(root) {
  const stages = [];
  const gh = (args) => {
    try {
      return JSON.parse(
        execFileSync('gh', ['api', ...args], {
          cwd: root,
          encoding: 'utf8',
          timeout: 15000,
          stdio: ['ignore', 'pipe', 'ignore'],
        }),
      );
    } catch {
      return null;
    }
  };
  const remote = git(root, ['config', '--get', 'remote.origin.url']);
  const m = /github\.com[:/]([^/]+\/[^/.]+)/.exec(remote);
  if (!m) return stages;
  const repo = m[1];
  const state = (r) =>
    !r ? 'none' : r.status !== 'completed' ? 'running' : r.conclusion === 'success' ? 'ok' : 'fail';
  const detail = (r) =>
    r
      ? `${r.head_sha.slice(0, 7)} \u00b7 ${r.updated_at.slice(0, 16).replace('T', ' ')}`
      : 'no runs';
  // owner 02.12 (R.249): the CI stage belongs to THIS branch: only a push/PR run of the branch's own HEAD counts, never a scheduled or older run on main
  const headSha = git(root, ['rev-parse', 'HEAD']);
  const ci = ciRunForHead(
    gh([`repos/${repo}/actions/workflows/ci.yml/runs?per_page=20&branch=main`])?.workflow_runs ??
      [],
    headSha,
  );
  stages.push({
    stage: 'CI',
    state: state(ci),
    detail: ci ? detail(ci) : `no run for ${String(headSha).slice(0, 7)} yet`,
    url: ci?.html_url ?? '',
  });
  const runs =
    gh([`repos/${repo}/actions/workflows/deploy-hosting.yml/runs?per_page=6`])?.workflow_runs ?? [];
  for (const target of ['test', 'prod']) {
    let found = null;
    for (const r of runs) {
      const jobs = gh([`repos/${repo}/actions/runs/${r.id}/jobs`])?.jobs ?? [];
      if (jobs.some((j) => j.name.toLowerCase().includes(target))) {
        found = r;
        break;
      }
    }
    stages.push({
      stage: `Deploy ${target}`,
      state: state(found),
      detail: detail(found),
      url: found?.html_url ?? '',
    });
  }
  return stages;
}

/** Copy-ready prompts that hand the agent exactly what is left. */
export function promptsOf(tasks, branches = []) {
  const out = [];
  const t = tasks.find((x) => x.active) ?? tasks[0];
  if (t) {
    const open = t.blocks.filter((b) => b.status === 'todo' || b.status === 'doing');
    if (open.length)
      out.push({
        label: `Finish ${open.length} open in ${t.task}`,
        text: `Continue ${t.task}: finish all remaining wf items (${open.map((b) => b.id).join(', ')}). Close each only with wf done --evidence. Do not stop or ask until they are done.`,
      });
    for (const b of t.blocks.filter((x) => x.status === 'blocked'))
      out.push({
        label: `Unblock ${b.id}`,
        text: `${t.task}: ${b.id} (${b.text}) is blocked. ${b.why}. Find a way around it yourself; if it truly needs me, tell me the one thing to do.`,
      });
  }
  if (branches.some((b) => b.kind === 'cpd')) out.push({ label: 'cpd', text: 'cpd' });
  return out;
}

/**
 * While `wf recheck` runs it lists the steps it is proving again; the widget animates exactly those squares.
 * A marker older than 20 minutes or from a dead process is ignored (a crashed run must not animate forever).
 */
export function markRechecking(
  tasks,
  raw,
  now,
  alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  },
) {
  let rc;
  try {
    rc = raw ? JSON.parse(raw) : null;
  } catch {
    rc = null;
  }
  if (!rc || !Array.isArray(rc.ids) || now - Number(rc.at ?? 0) > 20 * 60000) return 0;
  if (rc.pid && !alive(rc.pid)) return 0;
  const ids = new Set(rc.ids);
  let n = 0;
  for (const t of tasks) {
    const mine = [];
    // the marker names its task: the same step id (tests.1) in another task is not being proved (verifier finding)
    if (rc.task && t.task && rc.task !== t.task) continue;
    for (const b of t.blocks ?? [])
      if (ids.has(b.id)) {
        b.rechecking = true;
        mine.push(b.id);
        n += 1;
      }
    // owner 02.12 (R.256): a recheck that is running IS work in progress; the card must not say "next step" for what is being proved right now
    if (mine.length && t.next && t.next.kind === 'work')
      t.next = {
        kind: 'doing',
        stage: clip(t.next.stage ?? '', 40),
        id: clip(mine[0], 20),
        label: clipDots(
          `Re-checking ${mine.length} step${mine.length > 1 ? 's' : ''}: ${mine.slice(0, 4).join(', ')}`,
          120,
        ),
        note: 'proving outdated steps again by their real commands',
        prompt: '',
      };
  }
  return n;
}

/**
 * R.260: while an independent verifier runs for steps, the card says so (In progress, verifier running) instead of
 * "next step". The marker (`wf verifying`) expires after 30 minutes, so a verifier that never reported cannot stick.
 */
export function markVerifying(tasks, raw, now) {
  let m;
  try {
    m = raw ? JSON.parse(raw) : null;
  } catch {
    m = null;
  }
  if (!m || !Array.isArray(m.ids) || !m.ids.length || now - Number(m.at ?? 0) > 30 * 60000)
    return 0;
  let n = 0;
  for (const t of tasks) {
    if (m.task && t.task && m.task !== t.task) continue;
    const mine = (t.blocks ?? []).filter((b) => m.ids.includes(b.id) && b.status !== 'done');
    if (!mine.length) continue;
    n += mine.length;
    if (t.next && t.next.kind === 'work')
      t.next = {
        kind: 'doing',
        stage: clip(t.next.stage ?? '', 40),
        id: clip(mine[0].id, 20),
        label: clipDots(
          `Verifier running: ${mine
            .map((b) => b.id)
            .slice(0, 4)
            .join(', ')}`,
          120,
        ),
        note: 'an independent verifier is checking the work; the step closes on its verdict',
        prompt: '',
      };
  }
  return n;
}

/**
 * 02.12: the owner already said cpd and the pushed commit's pipeline is in flight (pipeline-state.json, written by the sync):
 * a "say cpd" card would be a lie, the script is proving those steps. Shows In progress with the pending steps instead.
 */
export function markPipeline(tasks, raw, cpdOpen, now) {
  let p;
  try {
    p = raw ? JSON.parse(raw) : null;
  } catch {
    p = null;
  }
  if (!cpdOpen || !p || !Array.isArray(p.pending) || !p.pending.length) return 0;
  if (now - Number(p.at ?? 0) > 30 * 60000) return 0;
  let n = 0;
  for (const t of tasks) {
    if (p.task && t.task && p.task !== t.task) continue;
    if (!t.next || t.next.kind !== 'cpd') continue;
    n++;
    t.next = {
      kind: 'doing',
      stage: clip(t.next.stage ?? '', 40),
      id: clip(p.pending[0], 20),
      label: clipDots(`Pipeline running: ${p.pending.slice(0, 4).join(', ')}`, 120),
      note: 'CI, deploys and mutation testing of the pushed commit follow their GitHub runs by script',
      prompt: '',
    };
  }
  return n;
}

export function buildSnapshot({
  root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd(),
  now = Date.now(),
  label = basename(root),
} = {}) {
  const raw = readFirst(root, 'wf.json');
  const wf = raw ? JSON.parse(raw) : {};
  const events = parseJournal(readFirst(root, 'wf-events.jsonl'));
  const pace = paceOf(events, now);
  const cur0 = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']) || 'main';
  const tasks = [];
  SNAP_STATE = wf;
  if (wf.task)
    tasks.push(
      summarize(
        wf.task.id,
        wf.items ?? [],
        true,
        pace,
        now,
        events,
        wf.task.title ?? '',
        wf.task.summary ?? '',
        wf.questions ?? [],
        wf.task.chat ?? '',
      ),
    );
  for (const p of wf.parked ?? []) {
    SNAP_STATE = { ...wf, ...p, items: p.items ?? [] };
    const t = summarize(
      p.task.id,
      p.items ?? [],
      false,
      pace,
      now,
      events,
      p.task.title ?? '',
      p.task.summary ?? '',
      p.questions ?? [],
      p.task.chat ?? '',
    );
    if (t.pct < 100) tasks.push(t);
  }
  const linear = linearCache(root);
  // The widget summary: what wf holds first, else the "Widget summary" block pulled from Linear into the cache.
  for (const t of tasks) if (!t.summary) t.summary = cleanSummary(linear[t.task]?.summary);
  const branches = withRemoteBranches(root, branchesOf(root))
    .map((b) => (b.kind === 'cpd' || b.name === cur0 ? b : classifyBranch(b, linear)))
    .map((b) => {
      const id = new RegExp(CONFIG.taskPattern.replace(/^\^|\$$/g, ''), 'i').exec(
        `${b.name} ${b.subject}`,
      )?.[0];
      const sum = id
        ? (tasks.find((t) => t.task === id.toUpperCase())?.summary ??
          cleanSummary(linear[id.toUpperCase()]?.summary))
        : '';
      return sum ? { ...b, summary: sum } : b;
    });
  for (const t of tasks) t.branch = cur0;
  let dashboardUrl = '';
  const m = /github\.com[:/]([^/]+\/[^/.\s]+)/.exec(
    git(root, ['config', '--get', 'remote.origin.url']),
  );
  const repo = m ? m[1] : '';
  let cfg = {};
  try {
    cfg = JSON.parse(readFileSync(join(root, 'devflow', 'devflow.config.json'), 'utf8'));
    dashboardUrl = cfg.dashboardUrl ?? '';
  } catch {
    /* config is optional */
  }
  // The project's name always; its logo only when the config names a file that exists (the publisher ships it).
  const logoOf = (key) => {
    const f = typeof cfg[key] === 'string' && cfg[key] ? cfg[key] : '';
    return f && existsSync(join(root, f)) ? `logo/${basename(f)}` : '';
  };
  markRechecking(tasks, readFirst(root, 'recheck-running.json'), now);
  markVerifying(tasks, readFirst(root, 'verifier-running.json'), now);
  {
    const at = cpdAt(join(root, '.claude', 'state', 'cpd-ok.json'));
    markPipeline(
      tasks,
      readFirst(root, 'pipeline-state.json'),
      Boolean(at) && now - at < CPD_TTL_MS,
      now,
    );
  }
  const project = {
    name: String(cfg.brand ?? basename(root)),
    logo: logoOf('logo'),
    logoLight: logoOf('logoLight'),
  };
  // watchdog liveness: the daemon's own heartbeat (the daemon publishes it every minute), so a dead one is visible
  const pipeline = cachedJson(
    root,
    `pipeline-${git(root, ['rev-parse', '--short', 'HEAD'])}`,
    15000,
    () => pipelineOf(root),
  );
  let watchdog = null;
  try {
    const hb = JSON.parse(readFileSync(join(root, '.claude', 'state', 'watchdog.json'), 'utf8'));
    watchdog = { ts: Number(hb.ts) || 0, finished: Boolean(hb.finished) };
  } catch {
    /* no heartbeat file: nothing to report */
  }
  // a cloud container is recycled between turns and kills the daemon (Claude Code on the web keeps only the repo), so the
  // wake chain (`wf wake` every minute via send_later) is the real liveness signal: the latest of the two counts
  try {
    const at = Number(
      JSON.parse(readFileSync(join(root, '.claude', 'state', 'wake.json'), 'utf8')).at,
    );
    if (at > 0)
      watchdog = { ts: Math.max(watchdog?.ts ?? 0, at), finished: Boolean(watchdog?.finished) };
  } catch {
    /* no wake stamp */
  }
  return {
    source: label,
    updatedAt: now,
    watchdog,
    tasks,
    branches,
    prompts: promptsOf(tasks, branches),
    pipeline,
    dashboardUrl,
    repo,
    project,
    insights: insightsOf(events, wf.items ?? [], now, pipeline),
    weak: (wf.weak ?? []).slice(-60).map((w) => ({
      id: w.id,
      text: clip(w.text, 400),
      source: w.source,
      status: w.status,
      foundAt: w.foundAt,
      ...(w.item ? { item: w.item } : {}),
      ...(w.fix ? { fix: clip(w.fix, 300) } : {}),
    })),
  };
}

if (process.argv[1] && basename(process.argv[1]) === 'wf-snapshot.mjs') {
  process.stdout.write(`${JSON.stringify(buildSnapshot())}\n`);
}

/** Removes claude.ai artifact links from free text; the widget shows them only as a copy button. */
export function noCanvasUrl(text) {
  return String(text ?? '')
    .replace(/https:\/\/claude\.ai\/(code\/)?artifact\/[A-Za-z0-9_-]+\S*/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;:)])/g, '$1')
    .trim();
}

/** The canvas link of an item; a Design QA item (qaKind design) inherits it from the design item it checks. */
export function canvasOf(items, i) {
  if (i.canvas) return i.canvas;
  if (i.qaKind === 'design') return items.find((d) => d.id === i.qaOf)?.canvas ?? '';
  return '';
}

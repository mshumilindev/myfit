#!/usr/bin/env node
/**
 * SPO-639 (WF-A): `wf` — mechanical task progress, like `git status`.
 *
 *   node scripts/wf.mjs start <TASK> [title]
 *   node scripts/wf.mjs add <item> [--kind ac|step|extra] [--text "…"] [--verify]
 *   node scripts/wf.mjs doing <item>
 *   node scripts/wf.mjs done <item> --evidence "<command|file|link>" [--verdict verify.json]
 *   node scripts/wf.mjs also <task> [title]   start another task; the current one is parked, the band shows both
 *   node scripts/wf.mjs switch <task>        make a parked task the active one
 *   node scripts/wf.mjs ready <TASK>         rename the work branch to ready-for-cpd/<TASK> (the cpd queue)
 *   node scripts/wf.mjs skip <item> --reason "why it was skipped"   (shown on hover in the band)
 *   node scripts/wf.mjs block <item> --needs design|cpd|access|legal|irreversible [--reason "…"]
 *   node scripts/wf.mjs unblock <item>
 *   node scripts/wf.mjs retext <item> <new text>   fix the description of an item
 *   node scripts/wf.mjs add <id> --text … --feature "<name>"   own category per feature (strict order, pause only between categories)
 *   node scripts/wf.mjs restage <item> <stage>   file an item under Development|Design|Tests|… instead of the keyword guess
 *   node scripts/wf.mjs unskip <item>        a skipped item that is needed again becomes todo
 *   node scripts/wf.mjs weak <text> [--source owner|watchdog|qa] [--item id]   record a weak spot (W.n) for later self-correction
 *   node scripts/wf.mjs weakfix <W.n> --evidence "…"
 *   node scripts/wf.mjs heartbeat
 *   node scripts/wf.mjs status
 *   node scripts/wf.mjs report [--at 02:15]   markdown for the Linear progress comment
 *
 * State: .claude/state/wf.json (gitignored); journal: .claude/state/wf-events.jsonl (ids/categories/time only).
 * WF_STATE_DIR overrides the directory (tests). Exit codes: 0 ok, 2 rejected input, 1 unexpected error.
 */
import { createHash } from 'node:crypto';
import { cpdAt, CPD_TTL_MS } from '../core/wf-cpd.mjs';
import { englishOnly, evidenceRule, ownerFirst, singleDoing } from '../core/wf-enforce.mjs';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { uptime as osUptime } from 'node:os';
import {
  ensureWatchdog,
  isAlive,
  kickRecheck,
  openWork,
  pipelinePending,
  triage,
} from './wf-watchdog.mjs';
import {
  labelOf,
  mergeHost,
  mergedText,
  ownerMessages,
  isWidgetPrompt,
  widgetPromptStep,
  budOf,
  budLabelOf,
  readCursor,
  stageOfMessage,
  amendsOf,
  worthAdding,
  writeCursor,
} from '../core/wf-intake.mjs';
import {
  emptyState,
  progress as progressOf,
  ID_RE,
  isValidState,
  nextItem,
  queueRunOrder,
  reduce,
  renderReport,
  renderStatus,
  stageNameOf,
  toJournalEntry,
  guessStage,
  stageBaseOf,
  isShippedOwnerRequest,
} from '../core/wf-core.mjs';
import { eventsFromInbox } from '../core/wf-inbox.mjs';

const BOOLEAN_FLAGS = new Set([
  'force',
  'verify',
  'no-branch',
  'live',
  'optional',
  'na',
  'locked',
  'probe',
]);
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Cross-process lock (O_EXCL lockfile) so parallel `wf` calls never lose updates; stale locks expire. */
function withLock(dir, fn) {
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, 'wf.lock');
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      closeSync(openSync(lock, 'wx'));
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10000) {
          // rename first: only one process can take a stale lock away, a fresh lock is never removed by mistake
          const stale = `${lock}.stale.${process.pid}`;
          renameSync(lock, stale);
          unlinkSync(stale);
        }
      } catch {
        /* released meanwhile */
      }
      if (Date.now() > deadline) throw new Error('wf.lock зайнятий — повторіть', { cause: e });
      sleep(10);
    }
  }
  try {
    return fn();
  } finally {
    try {
      unlinkSync(lock);
    } catch {
      /* already gone */
    }
  }
}

const ROOT = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
/** E5-backed proof that an outdated CI/deploy step was re-run by a real cpd: the word is fresh and a run id is cited. */
function cpdRunProof(evidence) {
  if (typeof evidence !== 'string' || !/\brun\s+\d{6,}\b/i.test(evidence)) return false;
  const at = cpdAt(join(defaultDir(), 'cpd-ok.json'), process.env.WF_TRANSCRIPT_ROOT || undefined);
  return Boolean(at) && Date.now() - at < CPD_TTL_MS;
}
const defaultDir = () => process.env.WF_STATE_DIR ?? join(ROOT, '.claude/state');

export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--') && BOOLEAN_FLAGS.has(a.slice(2))) {
      flags[a.slice(2)] = true;
    } else if (a.startsWith('--') && a.includes('=')) {
      flags[a.slice(2, a.indexOf('='))] = a.slice(a.indexOf('=') + 1);
    } else if (a.startsWith('--')) {
      flags[a.slice(2)] =
        argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[(i += 1)] : true;
    } else positional.push(a);
  }
  return { positional, flags };
}

/** Reads `verify.json` ({ verdict: 'PASS'|'FAIL'|'CANNOT_VERIFY', verifiers: [...] }); only the verdict is kept. */
export function readVerdict(file) {
  if (typeof file !== 'string') return undefined;
  try {
    const v = JSON.parse(readFileSync(file, 'utf8'));
    const ok = Array.isArray(v.verifiers) && v.verifiers.length > 0;
    return ok && ['PASS', 'FAIL', 'CANNOT_VERIFY'].includes(v.verdict) ? v.verdict : undefined;
  } catch {
    return undefined;
  }
}

export function buildEvent(cmd, { positional, flags }, now = Date.now()) {
  const [first, ...rest] = positional;
  switch (cmd) {
    case 'start':
    case 'also':
    case 'switch':
      return {
        type: cmd,
        ts: now,
        task: first,
        title: rest.join(' '),
        ...(typeof flags.summary === 'string' ? { summary: flags.summary } : {}),
        ...(flags.force === true ? { force: true } : {}),
        ...(typeof flags.owner === 'string' ? { ownerWord: flags.owner } : {}),
      };
    case 'ask':
      // wf ask "<question>" [--options "a|b|c"] [--item ID]
      return {
        type: 'ask',
        ts: now,
        text: positional.join(' '),
        ...(typeof flags.options === 'string' ? { options: flags.options.split('|') } : {}),
        ...(typeof flags.item === 'string' ? { item: flags.item } : {}),
      };
    case 'answer':
      // wf answer ASK.n "<text>"  (the owner answered in chat)
      return { type: 'answer', ts: now, question: first, text: rest.join(' '), via: 'chat' };
    case 'dismissq':
      return { type: 'dismissq', ts: now, question: first };
    case 'chat':
      // wf chat <claude.ai link>  (active task)  or  wf chat --task <id> <link>
      return {
        type: 'chat',
        ts: now,
        text: positional.join(' '),
        ...(typeof flags.task === 'string' ? { task: flags.task } : {}),
      };
    case 'summary': {
      // wf summary <text...>  (active task)  or  wf summary --task <id> <text...>
      return {
        type: 'summary',
        ts: now,
        text: positional.join(' '),
        ...(typeof flags.task === 'string' ? { task: flags.task } : {}),
      };
    }
    case 'add':
      return {
        type: 'add',
        ts: now,
        item: first,
        kind: flags.kind ?? 'step',
        text: typeof flags.text === 'string' ? flags.text : '',
        verify: flags.verify === true,
        ...(flags.optional ? { optional: true } : {}),
        ...(flags.locked ? { locked: true } : {}),
        ...(typeof flags.owner === 'string' ? { ownerWord: flags.owner } : {}),
        ...(flags.probe ? { probe: true } : {}),
        // --for "<feature>": ties a design/risk/plan item to the feature it unlocks (an unapproved design blocks that feature)
        ...(typeof flags.for === 'string' && flags.for.trim() ? { feature: flags.for.trim() } : {}),
        // --lane "<Category>": a locked bud shows in Later, tagged with this category, and moves there when it unlocks
        ...(typeof flags.lane === 'string' && flags.lane.trim() ? { lane: flags.lane.trim() } : {}),
        // --amends <id>: this request extends an earlier item instead of being new work; the squares show the link
        ...(typeof flags.amends === 'string' && flags.amends ? { amends: flags.amends } : {}),
        // explicit from day one: a missing stage means Development, never a keyword guess that hides work elsewhere
        // --feature "<name>" files the item under its own category "Development · <name>" (several features in one task:
        // the next feature never starts before the previous one is fully done)
        stage:
          typeof flags.feature === 'string' && flags.feature.trim()
            ? `Development · ${flags.feature.trim()}`.slice(0, 40)
            : typeof flags.stage === 'string'
              ? flags.stage
              : 'Development',
      };
    case 'doing':
      // --live: a real pipeline run (quality gate, CI, deploy) is going on right now, whatever the build category order says
      return {
        type: cmd,
        ts: now,
        item: first,
        ...(flags.live ? { live: true } : {}),
        // --force: owner explicitly ordered this step out of category order (e.g. "run Development QA first")
        ...(flags.force ? { force: true } : {}),
        ...(typeof flags.owner === 'string' ? { ownerWord: flags.owner } : {}),
        ...(typeof flags.note === 'string' ? { note: flags.note } : {}),
      };
    case 'reverify':
      return { type: 'reverify', ts: now, item: first };
    case 'reopen':
    case 'reuse':
      return {
        type: cmd,
        ts: now,
        item: first,
        reason: typeof flags.reason === 'string' ? flags.reason : rest.join(' '),
      };
    case 'qa-sync':
      // owner 29.11: every development item gets its own live-QA item; --since <hours> backfills recently finished ones
      return {
        type: 'qapolicy',
        ts: now,
        since: now - Number(flags.since ?? 6) * 3_600_000,
      };
    case 'note':
      return {
        type: cmd,
        ts: now,
        item: first,
        text: rest.join(' '),
        ...(flags.auto ? { auto: true } : {}),
        ...(flags.pct !== undefined && !Number.isNaN(Number(flags.pct))
          ? { pct: Number(flags.pct) }
          : {}),
      };
    case 'qa-cycle':
      return {
        type: 'qacycle',
        ts: now,
        item: first,
        verdict: String(flags.verdict ?? ''),
        text: rest.join(' '),
      };
    case 'lock':
      return {
        type: cmd,
        ts: now,
        item: first,
        ...(typeof flags.owner === 'string' ? { ownerWord: flags.owner } : {}),
      };
    case 'unlock':
      return {
        type: 'unlock',
        ts: now,
        item: first,
        ...(typeof flags.owner === 'string' ? { ownerWord: flags.owner } : {}),
      };
    case 'need':
    case 'unblock':
    case 'unskip':
      return { type: cmd, ts: now, item: first };
    case 'pause':
      return { type: 'pause', ts: now, item: first, reason: rest.join(' ') };
    case 'resume':
      return { type: 'resume', ts: now, item: first };
    case 'need-approval':
      return { type: 'needapproval', ts: now, item: first, reason: rest.join(' ') };
    case 'approve':
      return {
        type: 'approve',
        ts: now,
        item: first,
        ...(typeof flags.owner === 'string' ? { ownerWord: flags.owner } : {}),
      };
    case 'restage':
      return { type: cmd, ts: now, item: first, stage: rest[0] ?? '' };
    // owner queue, by hand (the widget writes the same operations through the inbox)
    case 'queue': {
      const text = positional.join(' ');
      const clientId = `cli-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      return {
        type: 'enqueue',
        ts: now,
        ref: clientId,
        clientId,
        text,
        ...(typeof flags.stage === 'string' ? { stage: flags.stage } : {}),
      };
    }
    case 'qedit':
      return { type: cmd, ts: now, item: first, text: rest.join(' ') };
    case 'qmove':
      return { type: cmd, ts: now, item: first, stage: rest.join(' ') };
    case 'qup':
    case 'qcancel':
      return { type: cmd, ts: now, item: first };
    case 'drop':
      return {
        type: cmd,
        ts: now,
        item: first,
        ...(flags.force ? { force: true } : {}),
        ...(typeof flags.owner === 'string' ? { ownerWord: flags.owner } : {}),
      };
    case 'retext':
      return {
        type: cmd,
        ts: now,
        item: first,
        text: rest.filter((w) => !w.startsWith('--')).join(' '),
      };
    case 'done':
      return {
        type: 'done',
        ts: now,
        item: first,
        evidence: flags.evidence === true ? '' : flags.evidence,
        verdict: readVerdict(flags.verdict),
        // --force: the work was finished before a new earlier category appeared (retroactive close, evidence still required)
        ...(flags.force ? { force: true } : {}),
        ...(typeof flags.owner === 'string' ? { ownerWord: flags.owner } : {}),
        // a real cpd run: the owner's `cpd` is inside its window AND the evidence names a GitHub run id
        ...(cpdRunProof(flags.evidence) ? { viaCpd: true } : {}),
      };
    case 'block':
      return {
        type: 'block',
        ts: now,
        item: first,
        needs: flags.needs,
        reason: typeof flags.reason === 'string' ? flags.reason : '',
      };
    case 'skip':
      return {
        type: 'skip',
        ts: now,
        item: first,
        reason: typeof flags.reason === 'string' ? flags.reason : '',
        ...(flags.na ? { na: true } : {}),
        ...(flags.force ? { force: true } : {}),
        ...(typeof flags.owner === 'string' ? { ownerWord: flags.owner } : {}),
      };
    case 'dropqa':
      return { type: cmd, ts: now, hours: Number(flags.hours ?? 4) };
    case 'unstart':
      return { type: cmd, ts: now, item: first };
    case 'weak':
      return {
        type: cmd,
        ts: now,
        text: [first, ...rest].filter(Boolean).join(' '),
        source: typeof flags.source === 'string' ? flags.source : 'owner',
        ...(flags.item ? { item: String(flags.item) } : {}),
      };
    case 'weakfix':
      return { type: cmd, ts: now, weak: first, evidence: String(flags.evidence ?? '') };
    case 'canvas':
      return { type: cmd, ts: now, item: first, link: rest.join(' ') };
    case 'na':
      return {
        type: cmd,
        ts: now,
        item: first,
        ...(flags.reason ? { reason: String(flags.reason) } : {}),
      };
    case 'heartbeat':
      return { type: 'heartbeat', ts: now };
    case 'watchdog':
      return { type: 'watchdog', ts: now, trigger: first };
    default:
      return null;
  }
}

function load(stateFile) {
  if (!existsSync(stateFile)) return emptyState();
  let state;
  try {
    state = JSON.parse(readFileSync(stateFile, 'utf8'));
  } catch {
    state = null;
  }
  return isValidState(state) ? state : null;
}

/** Inbox files of the task from a local folder (tests, manual use). */
function readInboxDir(d) {
  try {
    return readdirSync(d)
      .filter((f) => f.endsWith('.json'))
      .map((f) => ({ path: f, body: readFileSync(join(d, f), 'utf8') }));
  } catch {
    return [];
  }
}

/** Inbox files of the task from the wf-state branch on origin; offline or no branch means nothing to do. */
function readInboxFromGit(task) {
  const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const g = (args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 15000,
    });
  try {
    g(['fetch', '--quiet', '--depth=1', 'origin', 'wf-state']);
    const names = g(['ls-tree', '-r', '--name-only', 'FETCH_HEAD', `inbox/${task}/`])
      .split('\n')
      .filter((n) => n.endsWith('.json'));
    return names.slice(0, 100).map((n) => ({ path: n, body: g(['show', `FETCH_HEAD:${n}`]) }));
  } catch {
    return [];
  }
}

function apply(dir, event, args) {
  const stateFile = join(dir, 'wf.json');
  const state = load(stateFile);
  if (!state)
    return { code: 2, out: `wf: стан пошкоджено (${stateFile}) — виправте або видаліть файл` };
  if (!['start', 'also'].includes(event.type) && !state.task) {
    return { code: 2, out: 'wf: немає активної задачі (wf start <id>)' };
  }
  if (event.type === 'start' && !args.flags.force && state.task) {
    const open = state.items.filter((i) => i.status !== 'done' && i.status !== 'skipped').length;
    if (open > 0) {
      throw new Error(
        `задача ${state.task.id} має ${open} незакритих пунктів; start --force замінить її`,
      );
    }
  }
  // owner 29.11: a design is never closed or parked for approval without its canvas link (the owner cannot approve what he cannot see)
  if (
    (event.type === 'done' || (event.type === 'block' && event.needs === 'design')) &&
    !args.flags.force
  ) {
    const it = state.items.find((i) => i.id === event.item);
    if (
      it &&
      stageBaseOf(guessStage(it)) === 'Design' &&
      !it.canvas &&
      !it.na &&
      !isShippedOwnerRequest(it, event)
    ) {
      throw new Error(
        `${it.id} is a design item without a canvas link: publish the canvas and run wf canvas ${it.id} <link> first (owner rule 29.11)`,
      );
    }
  }
  // owner 30.11: rules are enforced here, in the script, not by the chat remembering them (wf-enforce.mjs)
  {
    const w = singleDoing(state, event) ?? (args.flags.force ? null : ownerFirst(state, event));
    if (w) throw new Error(w);
  }
  if (!args.flags.force) {
    const why =
      englishOnly(event) ??
      evidenceRule(
        state.items.find((i) => i.id === event.item),
        event,
      );
    if (why) throw new Error(why);
  }
  // E4 without Claude hooks: the state carries a hash of itself, refreshed by every wf write; a hand edit breaks it (cloud sessions run no hooks)
  const sealOf = (st) => {
    const rest = { ...st };
    delete rest.sealHash;
    return createHash('sha256').update(JSON.stringify(rest)).digest('hex');
  };
  if (state.sealHash && !args.flags.reseal && state.sealHash !== sealOf(state))
    throw new Error(
      'E4 state: wf.json was changed outside the wf CLI (seal mismatch). Revert the hand edit, or the owner runs wf <cmd> --reseal',
    );
  // E5 self-heal: git's own pre-push gate must be active in every clone, including the cloud one
  try {
    if (!spawnSync('git', ['config', 'core.hooksPath'], { encoding: 'utf8' }).stdout.trim())
      spawnSync('git', ['config', 'core.hooksPath', '.githooks']);
  } catch {
    /* no git: nothing to heal */
  }
  const next = reduce(state, event);
  next.sealHash = sealOf(next);
  const tmp = `${stateFile}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, stateFile);
  appendFileSync(join(dir, 'wf-events.jsonl'), `${JSON.stringify(toJournalEntry(event))}\n`);
  if (event.type === 'done') clearVerifying(dir, event.item);
  return { code: 0, out: renderStatus(next) };
}

/** A finished step is no longer being verified: drop it from the verifier marker (R.260). */
function clearVerifying(dir, id) {
  try {
    const file = join(dir, 'verifier-running.json');
    const m = JSON.parse(readFileSync(file, 'utf8'));
    if (Array.isArray(m.ids) && m.ids.includes(id))
      writeFileSync(file, JSON.stringify({ ...m, ids: m.ids.filter((x) => x !== id) }));
  } catch {
    /* no marker */
  }
}

/** Text of the single Later item a `bud` request becomes: the title plus how to split it once Later unlocks (owner 01.12, R.229). */
export function budText(title) {
  return `${title} | when unlocked, split it in this order: Spike (only if unclear: findings, Interaction with existing, role table), Design (canvas boards, Screens inventory), Risk (register, regression plan), Plan, Build (one item per feature), Development QA (live screenshots), Tests, Quality gate. Do not pre-split earlier.`;
}

/**
 * owner 02.12: every wf command shouts when open work has no live wake chain (the stamp is older than 3 min), so a chain that
 * stopped on purpose can never stay dead after the owner's next development message (e.g. `cpd`).
 */
export function run(argv, opts = {}) {
  const res = runCore(argv, opts);
  const dir = opts.dir ?? defaultDir();
  const now = opts.now ?? Date.now();
  if (['wake', 'status'].includes(argv[0]) || !res || typeof res.out !== 'string') return res;
  try {
    const ws = load(join(dir, 'wf.json'));
    const wf = join(dir, 'wake.json');
    if (
      ws?.task &&
      openWork(ws) > 0 &&
      existsSync(wf) &&
      !existsSync(join(dir, 'chain-stopped.json'))
    ) {
      const at = Number(JSON.parse(readFileSync(wf, 'utf8')).at) || 0;
      if (now - at > 3 * 60000)
        res.out = `WAKE-CHAIN DEAD: create send_later(delay_minutes 1, message "wf wake") NOW, then run wf wake\n${res.out}`;
    }
  } catch {
    /* best effort */
  }
  return res;
}

function runCore(argv, { dir = defaultDir(), now = Date.now() } = {}) {
  const [cmd, ...restArgs] = argv;
  if (cmd === 'wake') {
    // owner 30.11: the send_later chain that revives a dead container stamps itself here; triage shouts when the stamp goes stale
    try {
      writeFileSync(join(dir, 'wake.json'), JSON.stringify({ at: now }));
    } catch {
      /* best effort */
    }
    // owner 02.12 (R.261): a lost computer link ends the chain at once (it ran all night, burning tokens): the wake that
    // sees `--device lost` (the caller probes the link) writes the marker; while it stands every wake answers `stop chain`
    // without touching the daemon; only `--device ok` clears it (the caller re-arms the chain after the owner is back)
    const wakeDevice = parseArgs(restArgs).flags.device;
    const lostFile = join(dir, 'device-lost.json');
    try {
      if (wakeDevice === 'lost') writeFileSync(lostFile, JSON.stringify({ at: now }));
      else if (wakeDevice === 'ok' && existsSync(lostFile)) unlinkSync(lostFile);
    } catch {
      /* best effort */
    }
    // owner 02.12 (R.262): every `stop chain` leaves a marker so WAKE-CHAIN DEAD does not call for a chain that was ended on purpose;
    // `--device ok` is the explicit re-arm: it clears the marker and the stall counter
    const stoppedFile = join(dir, 'chain-stopped.json');
    const stopChain = (reason) => {
      try {
        writeFileSync(stoppedFile, JSON.stringify({ at: now, reason }));
      } catch {
        /* best effort */
      }
    };
    if (wakeDevice === 'ok') {
      for (const f of [stoppedFile, join(dir, 'wake-stall.json')]) {
        try {
          if (existsSync(f)) unlinkSync(f);
        } catch {
          /* best effort */
        }
      }
    }
    if (existsSync(lostFile)) {
      stopChain('link-lost');
      return {
        code: 0,
        out: 'stop chain \u00b7 computer link lost; re-arm after the owner is back (wf wake --device ok)',
      };
    }
    ensureWatchdog(dir, process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
    // owner 30.11 (R.212): the reply to a wake must be tiny English, never server text; nothing to report = say nothing
    const ws = load(join(dir, 'wf.json'));
    if (!ws || !ws.task) return { code: 0, out: 'idle \u00b7 no reply' };
    // owner 02.12: the wake also follows the pushed head's pipeline (the daemon may be gone with no open work): sync first, then count it as work
    const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
    if (!process.env.VITEST && !process.env.WF_STATE_DIR) {
      try {
        spawnSync(
          process.execPath,
          [join(dirname(fileURLToPath(import.meta.url)), 'wf-pipeline-sync.mjs')],
          {
            cwd: root,
            timeout: 40000,
            stdio: 'ignore',
            env: { ...process.env, CLAUDE_PROJECT_DIR: root },
          },
        );
        ensureWatchdog(dir, root);
      } catch {
        /* best effort */
      }
    }
    const wsNow = load(join(dir, 'wf.json')) ?? ws;
    const open = openWork(wsNow) + pipelinePending(dir);
    // owner 02.12 (R.256): the wake is also a reconciler: outdated steps with nothing proving them start their recheck now
    const kicked = kickRecheck(dir, root, wsNow);
    // owner 02.12 (R.262): a chain whose picture never changes ends itself (it ran for hours with the owner away): the
    // fingerprint is item ids + statuses + pending pipeline; STALL_WAKES identical wakes in a row = stop chain
    const stallFile = join(dir, 'wake-stall.json');
    let stall = { fp: '', n: 0 };
    try {
      stall = JSON.parse(readFileSync(stallFile, 'utf8'));
    } catch {
      /* first wake */
    }
    // progress inside a running step counts as change: the chat's own note time and pct (the watchdog's auto/STALE/UNATTENDED
    // notes are clock-driven and never count), plus which pipeline runs are pending, not only how many
    const ownNote = (i) => i.note && !/^(?:STALE|UNATTENDED|auto:)/.test(String(i.note));
    let pipe = '';
    try {
      const pj = JSON.parse(readFileSync(join(dir, 'pipeline-state.json'), 'utf8'));
      pipe = JSON.stringify(pj.pending ?? []);
    } catch {
      /* no pipeline */
    }
    const fp =
      wsNow.items
        .map((i) => `${i.id}:${i.status}:${i.pct ?? ''}:${ownNote(i) ? (i.noteAt ?? '') : ''}`)
        .join('|') + `#${pipelinePending(dir)}#${pipe}`;
    const n = stall.fp === fp ? (stall.n ?? 0) + 1 : 0;
    try {
      writeFileSync(stallFile, JSON.stringify({ fp, n }));
    } catch {
      /* best effort */
    }
    if (open > 0 && n >= 5) {
      stopChain('stalled');
      return {
        code: 0,
        out: `stop chain \u00b7 nothing changed for ${n} wakes; re-arm after the next development message`,
      };
    }
    if (open === 0 && progressOf(ws).pct < 100) stopChain('owner-gated');
    else if (open > 0) {
      try {
        if (existsSync(stoppedFile)) unlinkSync(stoppedFile);
      } catch {
        /* best effort */
      }
    }
    return {
      code: 0,
      // owner 02.12 (R.248): once only owner-gated steps are left (blocked, needs cpd) the chain ends; it is re-created only after the owner's next development message
      out:
        open > 0
          ? `ok ${progressOf(ws).pct}% \u00b7 ${open} open${kicked === 'started' ? ' \u00b7 recheck started' : ''}`
          : progressOf(ws).pct < 100
            ? 'stop chain \u00b7 only owner-gated steps left; re-arm after the next development message'
            : 'idle \u00b7 no reply',
    };
  }
  if (cmd === 'report') {
    const state = load(join(dir, 'wf.json'));
    return state && state.task
      ? {
          code: 0,
          out: renderReport(
            state,
            typeof parseArgs(restArgs).flags.at === 'string' ? parseArgs(restArgs).flags.at : '',
          ),
        }
      : { code: 2, out: 'wf: немає активної задачі (wf start <id>)' };
  }
  if (cmd === 'status' || cmd === undefined) {
    const state = load(join(dir, 'wf.json'));
    return state
      ? {
          code: 0,
          out: [
            renderStatus(state),
            // an owner request about how something looks belongs to Design, never to Development (owner 29.11)
            ...state.items
              .filter(
                (i) =>
                  /^R\.\d+$/.test(i.id) &&
                  !['done', 'skipped'].includes(i.status) &&
                  stageBaseOf(i.stage ?? 'Development') === 'Development' &&
                  stageOfMessage(i.text ?? '') === 'Design',
              )
              .map(
                (i) =>
                  `! ${i.id}: looks like a design request filed under Development: wf restage ${i.id} Design`,
              ),
          ].join('\n'),
        }
      : {
          code: 2,
          out: `wf: стан пошкоджено (${join(dir, 'wf.json')}) — виправте або видаліть файл`,
        };
  }
  if (cmd === 'runq') {
    // start the queue from the item that is logically first in the flow, not the first in line
    const state = load(join(dir, 'wf.json'));
    if (!state?.task) return { code: 0, out: 'wf runq: no active task' };
    if (state.items.some((i) => i.status === 'doing'))
      return { code: 0, out: 'wf runq: an item is already in progress; finish it first' };
    const pick = queueRunOrder(state)[0];
    if (!pick) return { code: 0, out: 'wf runq: the queue is empty' };
    try {
      withLock(dir, () =>
        apply(dir, { type: 'doing', ts: now, item: pick.id, force: true }, { flags: {} }),
      );
    } catch (e) {
      return { code: 2, out: `wf runq: ${e.message}` };
    }
    return { code: 0, out: `wf runq: started ${pick.id} (${pick.stage ?? ''}) ${pick.text}` };
  }
  if (cmd === 'verifying') {
    // owner 02.12 (R.260): an independent verifier is running for these steps; the card shows In progress, not "next step".
    // `wf verifying <id>... [--agent <name>]` before launching it; `wf verifying --clear` (or wf done <id>) removes it.
    const ids = restArgs.filter((a) => !a.startsWith('--'));
    const file = join(dir, 'verifier-running.json');
    if (restArgs.includes('--clear') || !ids.length) {
      writeFileSync(file, JSON.stringify({ at: 0, ids: [] }));
      return { code: 0, out: 'wf verifying: cleared' };
    }
    writeFileSync(
      file,
      JSON.stringify({ at: now, ids, task: load(join(dir, 'wf.json'))?.task?.id ?? '' }),
    );
    return { code: 0, out: `wf verifying: ${ids.join(', ')}` };
  }
  if (cmd === 'recheck') {
    const here = dirname(fileURLToPath(import.meta.url));
    const r = spawnSync(process.execPath, [join(here, 'wf-recheck.mjs'), ...restArgs], {
      encoding: 'utf8',
    });
    return {
      code: r.status ?? 1,
      out: (r.stdout || r.stderr || 'wf recheck: nothing outdated').trim(),
    };
  }
  if (cmd === 'bud') {
    // wf bud <id> "<title>": ONE locked item in Later per new request (owner 01.12, R.229). Its text carries the recipe for
    // splitting it when Later unlocks: nothing is pre-split, so an unclear request is not cut into the wrong steps.
    const [id, ...words] = restArgs.filter((a) => !a.startsWith('--'));
    const title = words.join(' ').trim();
    if (!id || !title) return { code: 2, out: 'wf: bud needs <id> "<title>"' };
    return run(
      [
        'add',
        id,
        '--kind',
        'extra',
        '--text',
        budText(title),
        '--locked',
        '--owner',
        'bud',
        '--lane',
        'Later',
      ],
      { dir, now },
    );
  }
  if (cmd === 'inbox') {
    const state = load(join(dir, 'wf.json'));
    if (!state?.task) return { code: 0, out: 'wf inbox: no active task' };
    const flags = parseArgs(restArgs).flags;
    const files =
      typeof flags.from === 'string' ? readInboxDir(flags.from) : readInboxFromGit(state.task.id);
    const events = eventsFromInbox(files, state, now);
    let applied = 0;
    for (const ev of events) {
      try {
        withLock(dir, () => apply(dir, ev, { flags: {} }));
        applied += 1;
        // Re-run pressed in the widget: prove that step again now, without the cache (detached, the inbox never waits)
        if (ev.type === 'rerunreq') {
          const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
          spawn(
            process.execPath,
            [
              join(dirname(fileURLToPath(import.meta.url)), 'wf-recheck.mjs'),
              '--only',
              ev.item,
              '--no-cache',
            ],
            {
              cwd: root,
              stdio: 'ignore',
              detached: true,
              env: { ...process.env, CLAUDE_PROJECT_DIR: root },
            },
          ).unref();
        }
      } catch {
        /* a refused operation (item already started, etc.) is consumed by the next ingest through `applied` only if it ran */
      }
    }
    return { code: 0, out: `wf inbox: ${files.length} file(s), ${applied} applied` };
  }
  const args = parseArgs(restArgs);
  const event = buildEvent(cmd, args, now);
  if (!event) return { code: 2, out: `wf: невідома команда: ${cmd}` };
  try {
    return withLock(dir, () => {
      const res = apply(dir, event, args);
      if (res.code === 0 && AUTO_START_AFTER.has(cmd)) autoStart(dir, now);
      return res;
    });
  } catch (e) {
    return { code: 2, out: `wf: ${e.message}` };
  }
}

/** Commands after which the chat must never be left with nothing in progress. */
const AUTO_START_AFTER = new Set([
  'done',
  'skip',
  'na',
  'block',
  'unskip',
  'reuse',
  'reopen',
  'add',
  'unblock',
  'unlock',
  'need',
  'status',
]);

/**
 * Hard rule (owner, 28.11): there is always one item in progress while work goes on. Cloud sessions run no hooks, so the
 * CLI itself starts the next item in order the moment the previous one closes, unless a category boundary is waiting
 * for the owner's review. Never throws: a refusal (order gate, lock) just leaves things as they were.
 */
function autoStart(dir, now) {
  try {
    const state = load(join(dir, 'wf.json'));
    if (!state?.task || state.items.some((i) => i.status === 'doing')) return;
    const next = nextItem(state);
    if (!next || next.status !== 'todo') return;
    if (state.boundary && stageNameOf(next) !== state.boundary.stage) return;
    apply(
      dir,
      {
        type: 'doing',
        ts: now,
        item: next.id,
        note: `starting ${next.id} (auto-started after the previous step closed)`,
      },
      { flags: {} },
    );
  } catch {
    /* best effort */
  }
}

/** After a state change, hand the snapshot to the publisher in the background (never blocks, never fails `wf`). */
function publishInBackground(cmd) {
  if (process.env.WF_PUBLISH === '0' || process.env.WF_STATE_DIR || process.env.VITEST) return;
  if (cmd === 'report') return; // status publishes too: the chat that ran it becomes the newest source and the widget follows it
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    spawn(process.execPath, [join(here, 'wf-publish.mjs')], {
      detached: true,
      stdio: 'ignore',
    }).unref();
  } catch {
    /* publishing is best effort */
  }
}

/** Downstream stages every task must show from the start until it is fully closed (never vanish from the progress). */
export const PIPELINE_SEED = [
  [
    'design-qa.1',
    'Design QA',
    'Pixel run: screenshot every screen of the real build and diff it against the approved design',
  ],
  ['design-qa.2', 'Design QA', 'Fix every difference, then repeat the pixel run until zero diffs'],
  [
    'design-qa.3',
    'Design QA',
    'Independent verifier (not the author) confirms the build matches the designs 100%',
  ],
  [
    'dev-qa.1',
    'Development QA',
    'Live run: use the real built app/widget on the owner machine (roles, addons, themes, widths) and screenshot every changed flow',
  ],
  [
    'dev-qa.2',
    'Development QA',
    'Fix every defect found and repeat the live run until the screenshots show zero defects',
  ],
  [
    'dev-qa.3',
    'Development QA',
    'Independent verifier (not the author) confirms on the live app that everything works 100% (PASS)',
  ],
  ['tests.1', 'Tests', 'Run the affected tests green on the final code'],
  ['gate.1', 'Quality gate', 'ESLint (0 errors)'],
  ['gate.2', 'Quality gate', 'Prettier format:check'],
  ['gate.3', 'Quality gate', 'Typecheck: client, desktop, dev-dashboard'],
  ['gate.4', 'Quality gate', 'Unit tests with root coverage thresholds 90/70/90/90'],
  ['gate.5', 'Quality gate', 'Client tests (8 shards) with threshold 80'],
  ['gate.6', 'Quality gate', 'Coverage floor guard (coverage:guard)'],
  ['gate.7', 'Quality gate', 'Patch coverage on changed client lines'],
  ['gate.8', 'Quality gate', 'Stylelint ratchet (lint:css)'],
  ['gate.9', 'Quality gate', 'Dependency cruiser: cycles and kit boundaries'],
  ['gate.10', 'Quality gate', 'Hygiene ratchet + kit-guard + detach guard'],
  ['gate.11', 'Quality gate', 'i18n:check parity across 5 locales'],
  ['gate.12', 'Quality gate', 'Deadcode check (unused exports)'],
  ['gate.13', 'Quality gate', 'Firestore rules on the emulator'],
  ['gate.14', 'Quality gate', 'Production build of the client'],
  ['gate.15', 'Quality gate', 'Storybook build'],
  ['gate.16', 'Quality gate', 'Copy-paste detector (jscpd, 1%)'],
  ['gate.17', 'Quality gate', 'Security: Semgrep, gitleaks, npm audit'],
  ['gate.18', 'Quality gate', 'Layout audits (chat, hero, stories) all shards'],
  ['gate.19', 'Quality gate', 'E2E: calls 390/1440 and passkeys'],
  ['gate.20', 'Quality gate', 'Mutation testing (Stryker) on the changed core'],
  ['ci.1', 'CI', 'CI green on the pushed commit (quality, smoke, layout)'],
  ['deploy-test.1', 'Deploy test', 'Deploy to the test environment and check it live'],
  [
    'deploy-functions.1',
    'Deploy prod',
    'Deploy Cloud Functions in batches of at most 10 (only when functions/ changed)',
    true,
  ],
  [
    'deploy-rules.1',
    'Deploy prod',
    'Deploy Firestore/Storage rules and indexes (only when they changed)',
    true,
  ],
  ['deploy-prod.1', 'Deploy prod', 'Deploy to prod after green CI and a good test deploy'],
];
export function seedPipeline(dir = defaultDir()) {
  const state = load(join(dir, 'wf.json'));
  const have = new Set((state?.items ?? []).map((i) => i.id));
  // every development item of this task gets its own live-QA item from now on (owner 29.11, always)
  if (state && !state.qaPerItem) run(['qa-sync', '--since', '0'], { dir });
  for (const [id, stage, text, optional] of PIPELINE_SEED)
    if (!have.has(id))
      run(
        [
          'add',
          id,
          '--kind',
          'step',
          '--stage',
          stage,
          '--text',
          text,
          ...(optional ? ['--optional'] : []),
        ],
        { dir },
      );
}

function git(args, cwd = ROOT) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}`.trim() };
}

/**
 * Branch convention, enforced here instead of in prose rules:
 *  - `start`/`also <TASK> [title]` puts the work on `work/<TASK>-<slug>` unless HEAD is already a work branch of that task
 *    (`--no-branch` skips it). Every task then shows up as its own "in development" branch in the widget.
 *  - `ready <TASK>` renames the task's work branch to `ready-for-cpd/<TASK>` (the queue the owner's "cpd" ships).
 * Best effort and never destructive: a failed git call only adds a note.
 */
export function branchStep(argv, cwd = ROOT) {
  const [cmd, task, ...rest] = argv;
  if (!['start', 'also', 'ready'].includes(cmd) || !ID_RE.test(task ?? '')) return '';
  if (!git(['rev-parse', '--git-dir'], cwd).ok) return '';
  const cur = git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd).out;
  if (cmd === 'ready') {
    if (cur.startsWith('ready-for-cpd/')) return `branch: already ${cur}`;
    if (!cur.startsWith(`work/${task}`))
      return `branch: HEAD is ${cur}, not work/${task}-…; nothing renamed`;
    const to = `ready-for-cpd/${task}`;
    return git(['branch', '-m', cur, to], cwd).ok
      ? `branch: ${cur} -> ${to}`
      : `branch: could not rename to ${to}`;
  }
  if (rest.includes('--no-branch') || cur.startsWith(`work/${task}`)) return '';
  const title = parseArgs(rest).positional.join(' ');
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'dev';
  const name = `work/${task}-${slug}`;
  const made = git(['checkout', '-b', name], cwd);
  return made.ok
    ? `branch: ${name}`
    : `branch: could not create ${name} (${made.out.slice(0, 80)})`;
}

/** Newest session transcript under the client's projects folder (the one being worked in), or ''. */
export function newestTranscript(home = process.env.HOME ?? '', maxAgeMs = 3 * 3600 * 1000) {
  let best = '';
  let bestAt = 0;
  try {
    const base = join(home, '.claude', 'projects');
    for (const d of readdirSync(base)) {
      const dir = join(base, d);
      for (const f of readdirSync(dir)) {
        if (!f.endsWith('.jsonl')) continue;
        const at = statSync(join(dir, f)).mtimeMs;
        if (at > bestAt && Date.now() - at < maxAgeMs) {
          best = join(dir, f);
          bestAt = at;
        }
      }
    }
  } catch {
    /* no transcripts here */
  }
  return best;
}

/** Files each unseen owner message as an R.n item (kind extra). Returns the new ids. Never throws. */
export function intakeFromTranscript({ dir = defaultDir(), transcript = newestTranscript() } = {}) {
  try {
    const file = join(dir, 'wf.json');
    const state = load(file);
    if (!transcript || !state?.task) return [];
    const cursorFile = join(dir, 'wf-intake.json');
    const since = readCursor(cursorFile);
    const fresh = ownerMessages(readFileSync(transcript, 'utf8'), since);
    if (!fresh.length) return [];
    let n = state.items.filter((i) => /^R\.\d+$/.test(i.id)).length;
    const known = new Set(state.items.map((i) => i.text));
    const ids = [];
    let lastId = state.items
      .filter((i) => /^R\.\d+$/.test(i.id))
      .map((i) => i.id)
      .sort((a, b) => Number(b.slice(2)) - Number(a.slice(2)))[0];
    for (const m of fresh) {
      // owner 30.11 (R.213): a prompt the widget generated is RUN, never filed; this holds for every item kind (R, L, Q, gate, ...)
      if (isWidgetPrompt(m.text)) {
        const stepId = widgetPromptStep(m.text);
        const target = stepId ? load(file)?.items.find((i) => i.id === stepId) : null;
        if (target && target.status === 'todo')
          run(['doing', stepId, '--note', 'picked up from the copied widget prompt'], { dir });
        continue;
      }
      const bud = budOf(m.text);
      const label = bud ? budLabelOf(bud) : labelOf(m.text);
      if (!worthAdding(m.text) || known.has(label)) continue;
      const host = bud ? null : mergeHost(state.items, m.text);
      if (host) {
        host.text = mergedText(host.text, m.text);
        run(['retext', host.id, host.text], { dir });
        known.add(label);
        continue;
      }
      const prefix = bud ? 'L' : 'R';
      do n += 1;
      while (state.items.some((i) => i.id === `${prefix}.${n}`));
      known.add(label);
      const r = run(
        [
          'add',
          `${prefix}.${n}`,
          '--kind',
          'extra',
          '--text',
          label,
          ...(bud ? ['--locked', '--owner', m.text, '--lane', 'Development'] : []),
          ...(!bud && stageOfMessage(m.text) === 'Design' ? ['--stage', 'Design'] : []),
          ...(!bud && amendsOf(m.text) && lastId ? ['--amends', lastId] : []),
        ],
        { dir },
      );
      if (r.code === 0) {
        ids.push(`${prefix}.${n}`);
        if (!bud) lastId = `${prefix}.${n}`;
      }
    }
    writeCursor(cursorFile, fresh[fresh.length - 1].ts);
    return ids;
  } catch {
    return [];
  }
}

if (process.argv[1] && basename(process.argv[1]) === 'wf.mjs') {
  const argv = process.argv.slice(2);
  const note = argv[0] === 'ready' ? branchStep(argv) : '';
  if (argv[0] === 'ready') {
    console.log(note);
    publishInBackground('ready');
    process.exit(note.includes('could not') ? 2 : 0);
  }
  // Hooks do not run in cloud sessions, so the CLI itself files every new owner message before it does anything else:
  // nothing the owner asked can slip past while wf is in use (it is used constantly).
  // (a WF_STATE_DIR override means a test or a sandbox: it never reads the real session)
  const filed = argv[0] === 'help' || process.env.WF_STATE_DIR ? [] : intakeFromTranscript();
  if (filed.length)
    console.log(`wf: filed ${filed.length} new owner message(s): ${filed.join(', ')}`);
  const { code, out } = run(argv);
  if (code === 0 && argv[0] !== 'help') ensureWatchdog(defaultDir(), ROOT);
  if (code === 0 && ['start', 'also'].includes(argv[0])) seedPipeline();
  const bnote = code === 0 ? branchStep(argv) : '';
  if (bnote) console.log(bnote);
  if (code === 0) publishInBackground(process.argv[2]);
  (code === 0 ? console.log : console.error)(out);
  if (code === 0 && (argv[0] === 'status' || argv[0] === undefined)) {
    try {
      const st = JSON.parse(readFileSync(join(defaultDir(), 'wf.json'), 'utf8'));
      for (const l of triage(st)) console.log(`triage:      ${l}`);
    } catch {
      /* best-effort */
    }
  }
  // a fresh container kills the daemon, the Monitor and any in-session timers: say so, the chat must re-arm them
  if (code === 0 && (argv[0] === 'status' || argv[0] === undefined) && osUptime() < 900)
    console.log(
      `! container restarted ${Math.round(osUptime() / 60)} min ago: daemon, Monitor (wf-watch.mjs) and send_later chain are gone; re-arm them now`,
    );
  if (code === 0 && (argv[0] === 'status' || argv[0] === undefined))
    console.log(
      `watchdog:    ${isAlive(defaultDir()) ? 'alive' : 'not running (starts with the next wf command while work is open)'}`,
    );
  process.exit(code);
}

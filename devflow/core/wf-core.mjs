/**
 * SPO-639 (WF-A): pure core of the `wf` workflow CLI — state reducer, progress and the git-status-like view.
 * No I/O here; scripts/wf.mjs owns files. Events carry ids/categories/time only (no free text, no evidence), so the
 * append-only journal can never hold personal data.
 */

export const KINDS = ['ac', 'step', 'extra'];
/** Why an item may wait for the owner. No generic "decision": the owner's rule is that Claude decides and goes on. */
/** The Claude chat a task belongs to: only claude.ai links, so the widget never opens anything else. */
export const CHAT_RE = /^https:\/\/claude\.ai\/(code\/session_|chat\/)[A-Za-z0-9_-]{6,80}$/;
export const NEEDS = ['design', 'cpd', 'access', 'legal', 'irreversible'];
const EVENT_TYPES = [
  'reverify',
  'rerunreq',
  'start',
  'summary',
  'chat',
  'add',
  'doing',
  'done',
  'block',
  'unblock',
  'unskip',
  'need',
  'lock',
  'unlock',
  'note',
  'qacycle',
  'needapproval',
  'approve',
  'pause',
  'resume',
  'reuse',
  'reopen',
  'na',
  'unstart',
  'dropqa',
  'canvas',
  'weak',
  'weakfix',
  'retext',
  'drop',
  'restage',
  'skip',
  'also',
  'switch',
  'heartbeat',
  'watchdog',
  'qapolicy',
  'enqueue',
  'qedit',
  'qmove',
  'qup',
  'qcancel',
  'ask',
  'answer',
  'dismissq',
];
/** Heartbeats in a row without a new `done` before status asks to change approach (never to stop). */
/** Ids are identifiers only, so the journal can never hold free text or personal data. */
export const ID_RE = /^[A-Za-z0-9._-]{1,40}$/;
export const STALL_AFTER = 5;
/** The only reasons `irreversible` may name (CLAUDE.md «Без підтверджень»). */
export const IRREVERSIBLE_RE =
  /\b(push|deploy|force|delet|drop|prod|production|migrat|release|tag)/i;

export function emptyState() {
  return { task: null, items: [], stall: 0, parked: [] };
}

/** Throws on malformed input; returns the event so callers can chain. */
export const SUMMARY_MAX = 120;

/** One plain line for the widget card: whitespace collapsed, no markdown marks, at most SUMMARY_MAX chars. */
export function cleanSummary(text) {
  const t = String(text ?? '')
    .replace(/[`*_#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > SUMMARY_MAX ? `${t.slice(0, SUMMARY_MAX - 1).trimEnd()}…` : t;
}

export const QUESTION_MAX = 400;
export const QUESTION_OPTIONS = 4;
/** One plain paragraph for a question or an answer (data only: capped, never executed). */
export const cleanQuestion = (t) =>
  String(t ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, QUESTION_MAX);
/** Quick answers Claude offers with a question: at most four, short, unique. */
export const cleanOptions = (list) =>
  [...new Set((Array.isArray(list) ? list : []).map((o) => cleanQuestion(o).slice(0, 60)))]
    .filter(Boolean)
    .slice(0, QUESTION_OPTIONS);

export const QUEUE_STAGE = 'Development · Queue';
/** Owner queue text: one line, capped. It is data only: nothing in it is ever executed. */
export const cleanQueueText = (t) =>
  String(t ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
const queueStage = (s) => {
  const v = String(s ?? '')
    .trim()
    .slice(0, 40);
  return v || QUEUE_STAGE;
};

export function validateEvent(event) {
  if (!event || typeof event !== 'object') throw new Error('event must be an object');
  if (!EVENT_TYPES.includes(event.type)) throw new Error(`unknown event type: ${event.type}`);
  if (typeof event.ts !== 'number') throw new Error('event.ts must be a number');
  if (event.type === 'add' && !KINDS.includes(event.kind))
    throw new Error('add needs a valid kind');
  if (event.type === 'block' && !NEEDS.includes(event.needs))
    throw new Error('block needs a valid category');
  if (
    event.type === 'block' &&
    event.needs === 'irreversible' &&
    !IRREVERSIBLE_RE.test(String(event.reason ?? ''))
  )
    throw new Error(
      'irreversible is only for push, deploy, force, delete or prod data; a pause, a test or a wait is not a blocker (CLAUDE.md: no blocking for reversible steps)',
    );
  if (
    [
      'add',
      'doing',
      'done',
      'block',
      'unblock',
      'unskip',
      'need',
      'lock',
      'unlock',
      'note',
      'qacycle',
      'needapproval',
      'approve',
      'pause',
      'resume',
      'reuse',
      'reopen',
      'reverify',
      'rerunreq',
      'na',
      'retext',
      'drop',
      'restage',
      'skip',
    ].includes(event.type) &&
    !ID_RE.test(event.item ?? '')
  ) {
    throw new Error(`${event.type} needs an item id (A-Z a-z 0-9 . _ -, up to 40 chars)`);
  }
  if (event.type === 'enqueue') {
    if (!ID_RE.test(event.clientId ?? '')) throw new Error('enqueue needs a clientId');
    if (!cleanQueueText(event.text)) throw new Error('enqueue needs text');
  }
  if (['qedit', 'qmove', 'qup', 'qcancel'].includes(event.type) && !ID_RE.test(event.item ?? ''))
    throw new Error(`${event.type} needs an item id`);
  if (event.type === 'ask' && !cleanQuestion(event.text))
    throw new Error('ask needs the question text');
  if (['answer', 'dismissq'].includes(event.type) && !ID_RE.test(event.question ?? ''))
    throw new Error(`${event.type} needs a question id (ASK.n)`);
  if (event.type === 'answer' && !cleanQuestion(event.text)) throw new Error('answer needs text');
  if (event.type === 'chat' && !CHAT_RE.test(String(event.text ?? '').trim()))
    throw new Error('chat needs a https://claude.ai/code/session_… or /chat/… link');
  if (event.type === 'summary' && !cleanSummary(event.text))
    throw new Error('summary needs text (one short line for the widget card)');
  if (event.type === 'skip' && !String(event.reason ?? '').trim())
    throw new Error('skip needs a reason (shown to the owner on hover)');
  if (['start', 'also', 'switch'].includes(event.type) && !ID_RE.test(event.task ?? '')) {
    throw new Error('start needs a task id (A-Z a-z 0-9 . _ -, up to 40 chars)');
  }
  if (event.type === 'done' && !String(event.evidence ?? '').trim()) {
    throw new Error('done needs evidence (command, file or link)');
  }
  return event;
}

function findItem(state, id) {
  const item = state.items.find((i) => i.id === id);
  if (!item) throw new Error(`unknown item: ${id}`);
  return item;
}

function assertFrom(item, allowed, type) {
  if (!allowed.includes(item.status)) {
    throw new Error(`invalid transition: ${type} on ${item.id} (${item.status})`);
  }
}

const STATUSES = ['todo', 'doing', 'done', 'blocked', 'skipped'];

/**
 * Categories (stages) in work order. A feature of the task is a stage "Development · <feature>": features rank as
 * Development and keep the order they were added in. The next category never starts before the previous one is
 * fully done (blocked and skipped items do not hold it).
 */
export const STAGE_CANON = [
  'Spike',
  'Design',
  'Risk',
  'Plan',
  'Development',
  'Design QA',
  'Development QA',
  'Legal',
  'Tests',
  'Quality gate',
  'CI',
  'Deploy test',
  'Deploy prod',
];
export const stageNameOf = (i) => String(i?.stage || 'Development');
export const stageBaseOf = (name) => String(name).split(' · ')[0];
export function stageList(items) {
  const first = new Map();
  items.forEach((i, at) => {
    const n = stageNameOf(i);
    if (!first.has(n)) first.set(n, at);
  });
  const rank = (n) => {
    const at = STAGE_CANON.indexOf(stageBaseOf(n));
    return at < 0 ? STAGE_CANON.indexOf('Development') : at;
  };
  return [...first.keys()].sort((a, b) => rank(a) - rank(b) || first.get(a) - first.get(b));
}
/**
 * Work category of an item. Order of trust: explicit `stage` (every new item gets one: `wf add` defaults to Development,
 * downstream/design work passes --stage), then the id prefix (ci.1, deploy-test.2 ...), then a keyword guess that only
 * exists for old items that were added before stages were explicit.
 */
/**
 * Category must match the work (owner 30.11, hard): an item whose text starts with a category label ("Design: …",
 * "Spike: …", "Risk: …", "Plan: …", "Tests: …", "Legal: …") may only live in that category, never in a Development feature.
 */
const LABEL_STAGE = {
  design: 'Design',
  spike: 'Spike',
  risk: 'Risk',
  plan: 'Plan',
  tests: 'Tests',
  legal: 'Legal',
};
export function categoryMismatch(text, stage) {
  const m = /^\s*(design|spike|risk|plan|tests|legal)\s*[:\u2014-]/i.exec(String(text ?? ''));
  if (!m) return null;
  const want = LABEL_STAGE[m[1].toLowerCase()];
  const have = stageBaseOf(String(stage ?? ''));
  // Later is a parking lane for locked items, not a work category
  if (have === 'Later') return null;
  return have === want ? null : { want, have: String(stage ?? '') || 'Development' };
}

export function guessStage(i) {
  if (i.stage) return String(i.stage);
  const byId = {
    ci: 'CI',
    'deploy-test': 'Deploy test',
    'deploy-prod': 'Deploy prod',
    tests: 'Tests',
    gate: 'Quality gate',
    spike: 'Spike',
    design: 'Design',
    'design-qa': 'Design QA',
    'dev-qa': 'Development QA',
    risk: 'Risk',
    plan: 'Plan',
    legal: 'Legal',
  };
  const prefix = String(i.id ?? '')
    .toLowerCase()
    .split('.')[0];
  if (byId[prefix]) return byId[prefix];
  const t = `${i.text ?? ''}`.toLowerCase();
  const rules = [
    ['Deploy prod', /\bprod\b|production|release/],
    ['Deploy test', /deploy|\bcpd\b|hosting/],
    ['CI', /\bci\b|pipeline|workflow|lighthouse|semgrep|bundle budget/],
    ['Spike', /spike|research/],
    ['Design', /design|mockup|canvas|\bui\b|widget|dashboard screen/],
    ['Risk', /risk|regression/],
    ['Plan', /\bplan\b|spec\b/],
    ['Tests', /\btests?\b|verify|verifier|calibrat|coverage|mutation/],
    ['Legal', /legal|consent|policy|privacy/],
  ];
  for (const [name, re] of rules) if (re.test(t)) return name;
  return 'Development';
}

const CPD_BASES = new Set(['CI', 'Deploy test', 'Deploy prod']);
const DOWNSTREAM_BASES = new Set([
  'Development QA',
  'Tests',
  'Quality gate',
  'CI',
  'Deploy test',
  'Deploy prod',
]);
/**
 * Downstream items (tests, CI, deploys) finished before a later non-downstream item was added no longer cover the whole
 * task: they must be proven again. Uses `item.doneAt` and `state.lastAdd`, both kept by the reducer.
 */
/** Minutes after which an auto-started item nobody has touched counts as unattended (owner 30.11). */
export const UNATTENDED_MIN = 3;

/**
 * Items that wf started by itself (auto-start) and that the chat has not touched since: the card says "in progress"
 * but nobody works on it. The auto-start note is the marker; the chat's first own `wf note` replaces it.
 */
export function unattendedItems(state, now = Date.now()) {
  return (state?.items ?? [])
    .filter(
      (i) =>
        i.status === 'doing' &&
        !i.autoNote &&
        /auto-started/.test(String(i.note ?? '')) &&
        now - (i.noteAt ?? i.startedAt ?? now) >= UNATTENDED_MIN * 60000,
    )
    .map((i) => ({ id: i.id, minutes: Math.round((now - (i.noteAt ?? i.startedAt)) / 60000) }));
}

export function staleItems(state) {
  const last = state.lastAdd ?? 0;
  return state.items.filter(
    (i) =>
      i.status === 'done' &&
      // reopened on purpose (a CI/deploy proof of older code): outdated until it is proven again, whatever the clock says
      (i.outdated === true || (last > 0 && typeof i.doneAt === 'number' && i.doneAt < last)) &&
      // a per-item live QA verifies only its own development item, so later work never makes it outdated (owner 29.11)
      !isQaItem(i) &&
      // the generic dev-qa.1-3 steps are QA too: new work gets its own qa.<id>, so it never makes them outdated (owner 29.11: "як qa може бути outdated?")
      stageBaseOf(guessStage(i)) !== 'Development QA' &&
      DOWNSTREAM_BASES.has(stageBaseOf(guessStage(i))),
  );
}
/**
 * Owner 02.12 (R.259): what a recheck must prove again = outdated finished steps PLUS outdated steps that went back to `doing`
 * (wf auto-starts the next step, or Claude starts it): such a step is no longer `done`, so `staleItems` forgets it, nothing
 * proved it, and every gate behind it was refused ("Tests is not closed"). Both are the same job.
 */
export function reproveItems(state) {
  const last = state.lastAdd ?? 0;
  const resumed = state.items.filter(
    (i) =>
      i.status === 'doing' &&
      typeof i.doneAt === 'number' &&
      (i.outdated === true || (last > 0 && i.doneAt < last)) &&
      !isQaItem(i) &&
      stageBaseOf(guessStage(i)) !== 'Development QA' &&
      DOWNSTREAM_BASES.has(stageBaseOf(guessStage(i))),
  );
  return [...staleItems(state), ...resumed];
}
const isOpen = (i) => i.status === 'todo' || i.status === 'doing';
/** The earliest category with an open item that comes before `item`'s category, or null. */
/** A conditional step nobody needed yet: hidden, uncounted, never blocks anything until `wf need <id>`. */
export const isHidden = (i) => i.optional === true && i.status === 'todo';
/**
 * A locked item ("bud": blocked until done) waits until every other visible item is closed: no todo, doing or blocked
 * work left. Skipped steps do not hold it (they were closed on purpose). It is hidden from "next" and cannot start early.
 */
export const everythingElseClosed = (items, self) =>
  !items.some(
    (i) =>
      i !== self &&
      !i.locked &&
      !isHidden(i) &&
      (i.status === 'todo' || i.status === 'doing' || i.status === 'blocked'),
  );
export const isLockedNow = (items, i) =>
  i.locked === true && i.status === 'todo' && !everythingElseClosed(items, i);
export function blockingStage(items, item) {
  if (item.kind === 'extra') return null;
  const mine = stageNameOf(item);
  for (const st of stageList(items)) {
    if (st === mine) return null;
    const open = items.filter(
      (i) =>
        stageNameOf(i) === st &&
        isOpen(i) &&
        !isHidden(i) &&
        !i.locked &&
        !waitingDesignQa(items, i) &&
        // technical debt first (owner 29.11): a design not yet started never holds back any later work (development, its QA)
        !(stageBaseOf(st) === 'Design' && stageBaseOf(mine) !== 'Design' && i.status === 'todo') &&
        i.id !== item.id,
    );
    if (open.length) return { stage: st, ids: open.map((i) => i.id) };
  }
  return null;
}
/** The one item to work on now: the one in progress, else the first open item of the earliest open category. */
/** Per-item Development QA (owner 29.11, always): every development item has its own live-QA item `qa.<id>`. */
export const isQaItem = (i) => typeof i.qaOf === 'string';
/** A Design QA square whose design is not finished yet: visible at once, but it holds nothing back. */
const developmentRunning = (items) =>
  items.some(
    (d) =>
      !d.locked &&
      !d.optional &&
      !isQaItem(d) &&
      !isBudText(d) &&
      (d.status === 'todo' || d.status === 'doing') &&
      stageBaseOf(guessStage(d)) === 'Development',
  );
// Design QA compares the BUILT feature with the approved design, so it waits until its design is done and the development is finished (owner 29.11)
const waitingDesignQa = (items, i) =>
  i.qaKind === 'design' &&
  (items.find((d) => d.id === i.qaOf)?.status !== 'done' || developmentRunning(items));
// a bud (a deferred idea the owner files with "bud:" or talks about as a bud) is never QA'd: nothing is built for it yet (owner 29.11)
const isBudText = (i) => /\bbud\b/i.test(String(i.text ?? ''));
const devEligible = (i) =>
  !i.locked &&
  !i.optional &&
  !isQaItem(i) &&
  !isBudText(i) &&
  stageBaseOf(guessStage(i)) === 'Development';
const designEligible = (i) =>
  !i.locked && !i.optional && !isQaItem(i) && stageBaseOf(guessStage(i)) === 'Design';
/** Every development item gets its Development QA square, every design item its Design QA square, the moment it exists (owner 29.11). */
const qaItemOf = (i) =>
  designEligible(i)
    ? {
        id: `dq.${i.id}`,
        text: `Design QA of ${i.id}: ${i.text ?? ''}`.slice(0, 140),
        kind: 'step',
        status: 'todo',
        stage: 'Design QA',
        qaOf: i.id,
        qaKind: 'design',
      }
    : {
        id: `qa.${i.id}`,
        text: `Live QA of ${i.id}: ${i.text ?? ''}`.slice(0, 140),
        kind: 'step',
        status: 'todo',
        stage: 'Development QA',
        qaOf: i.id,
        ...(i.status === 'done' ? { armed: true } : {}),
      };
/** owner 30.11 (mechanical, not a rule for the chat): an approved design ALWAYS has its feature's Development, then Design QA, then Development QA. */
function seedApprovedChain(next, item) {
  if (!(stageBaseOf(guessStage(item)) === 'Design' && !item.optional && !isQaItem(item))) return;
  let dev = next.items.find((i) => i.designOf === item.id);
  if (!dev) {
    // one shared category for every approved design (owner 30.11: a category per design was far too many features)
    const name = 'Approved designs';
    dev = {
      id: `${item.id}.dev`,
      text: `Build the approved design ${item.id}: ${item.text ?? ''}`.slice(0, 140),
      kind: 'step',
      status: 'todo',
      stage: `Development · ${name}`,
      feature: name,
      designOf: item.id,
      ...(item.canvas ? { canvas: item.canvas } : {}),
    };
    next.items.push(dev);
  }
  next.qaPerItem = true;
  if (!next.items.some((i) => i.qaOf === item.id)) next.items.push(qaItemOf(item));
  if (!next.items.some((i) => i.qaOf === dev.id)) next.items.push(qaItemOf(dev));
}
/** Development work (and its live QA) still open: no new design may start while any exists (owner 29.11, categorical). */
export const developmentOpen = (state) =>
  state.items.filter(
    (i) =>
      // a blocked one counts too (owner 29.11): probe and re-shoot it first; only if truly impossible, pause, never start a design
      (i.status === 'todo' || i.status === 'doing' || i.status === 'blocked') &&
      // waiting for the owner's cpd is not open work for the chat: nothing can be done on it before the push (owner 30.11)
      !(i.status === 'blocked' && i.needs === 'cpd') &&
      !i.optional &&
      !isLockedNow(state.items, i) &&
      !waitingDesignQa(state.items, i) &&
      ['Development', 'Development QA', 'Design QA'].includes(stageBaseOf(guessStage(i))),
  );
/** Open live QA of a finished development item: until it passes, no other development work may start. */
/** The feature an item belongs to: its Development · <name> category, the subject's for a QA item, or an explicit item.feature. */
export function featureOf(state, i) {
  if (typeof i.feature === 'string' && i.feature) return i.feature;
  if (isQaItem(i)) {
    const d = state.items.find((x) => x.id === i.qaOf);
    return d ? featureOf(state, { ...d, qaOf: undefined }) : null;
  }
  const n = stageNameOf(i);
  return n.startsWith('Development · ') ? n.slice('Development · '.length) : null;
}
/** Items waiting for the owner's approval (the "requires approval" square, owner 29.11): they block the rest of their feature. */
// a skipped / not-needed item can no longer wait for approval (a done design still can: it holds its feature)
export const approvalPending = (state) =>
  state.items.filter((i) => i.needsApproval && i.status !== 'skipped');
export function approvalBlocking(state, item) {
  // owner 30.11: one pending approval stops ALL work, not only its own feature. Exempt: the pending item itself and its own QA.
  if (item.needsApproval) return null;
  if (isQaItem(item) && approvalPending(state).some((p) => p.id === item.qaOf)) return null;
  return approvalPending(state)[0] ?? null;
}

export function qaOpenFor(state) {
  return state.items.filter(
    (q) =>
      isQaItem(q) &&
      q.qaKind !== 'design' &&
      (q.status === 'todo' || q.status === 'doing') &&
      (q.armed === true || holdsLine(state.items.find((d) => d.id === q.qaOf))),
  );
}

// a finished item, or one reopened for the owner's cpd, still has its live QA in front of the next development item
function holdsLine(d) {
  return d?.status === 'done' || (d?.status === 'blocked' && d.needs === 'cpd');
}

/** QA of finished items that still holds the line: todo/doing, and blocked for anything except the owner's cpd (owner 29.11, hard). */
export function qaHoldingLine(state) {
  return state.items.filter(
    (q) =>
      isQaItem(q) &&
      !approvalBlocking(state, q) &&
      q.qaKind !== 'design' &&
      (q.status === 'todo' ||
        q.status === 'doing' ||
        (q.status === 'blocked' &&
          !(q.needs === 'cpd' && /\b(cpd|pushed|deploy(ed|ment)?)\b/i.test(q.reason ?? '')))) &&
      (q.armed === true || holdsLine(state.items.find((d) => d.id === q.qaOf))),
  );
}

export function nextItem(state) {
  const doing = state.items.find((i) => i.status === 'doing');
  if (doing) return doing;
  // a finished development item is QA'd right away, before any other development item (owner 29.11)
  if (state.qaPerItem) {
    const q = qaOpenFor(state).find((x) => x.status === 'todo' && !approvalBlocking(state, x));
    if (q) return q;
  }
  // a re-verification the owner asked for never waits behind new work (it used to hang for hours): it is next right after
  // what is in progress, development first, then its QA, then Design QA (owner 29.11)
  const rvRank = (i) => (isQaItem(i) ? 1 : stageBaseOf(guessStage(i)) === 'Design QA' ? 2 : 0);
  const rvFirst = state.items
    .filter((i) => i.status === 'done' && i.reverify === true)
    .sort((a, b) => rvRank(a) - rvRank(b))[0];
  if (rvFirst) return rvFirst;
  // a blocker probe (a hard or possibly blocking place) runs before anything else: if it blocks, `wf block` says so at once
  const probe = state.items.find(
    (i) => i.probe && i.status === 'todo' && !isHidden(i) && !isLockedNow(state.items, i),
  );
  if (probe) return probe;
  const devOpen = developmentOpen(state).length > 0;
  for (const st of stageList(state.items)) {
    if (devOpen && stageBaseOf(st) === 'Design') continue;
    // QA of a finished item still holds the line (even blocked): new development is not offered as the next step
    if (state.qaPerItem && stageBaseOf(st) === 'Development' && qaHoldingLine(state).length)
      continue;
    const todo = state.items.filter(
      (i) =>
        stageNameOf(i) === st &&
        i.status === 'todo' &&
        !waitingDesignQa(state.items, i) &&
        // the QA of an unfinished item is never the next step: its item has to be done first
        !(isQaItem(i) && state.items.find((d) => d.id === i.qaOf)?.status !== 'done') &&
        !isHidden(i) &&
        !approvalBlocking(state, i) &&
        !isLockedNow(state.items, i),
    );
    if (todo.length) return orderTodo(todo)[0];
  }
  // everything new is done: what is left is proving the downstream work again (outdated tests, CI, deploys)
  // (CI and deploys are proven by `cpd`, the owner's word, so only tests are re-run by the chat itself)
  // an outdated generic Development QA step (dev-qa.1-3) is real live work for the chat, never left unattended (owner 29.11)
  const outdated = staleItems(state);
  // a re-verification the owner asked for is live work too: development first, then its QA, then Design QA
  const rank = (i) => (isQaItem(i) ? 1 : stageBaseOf(guessStage(i)) === 'Design QA' ? 2 : 0);
  const reverifying = state.items
    .filter((i) => i.status === 'done' && i.reverify === true)
    .sort((a, b) => rank(a) - rank(b));
  return (
    reverifying[0] ??
    outdated.find((i) => stageBaseOf(guessStage(i)) === 'Tests') ??
    outdated.find((i) => stageBaseOf(guessStage(i)) === 'Development QA') ??
    null
  );
}

/**
 * The owner's queued items in the order they were added (R.225: the queue order never changes).
 */
export function queueRunOrder(state) {
  return state.items.filter((i) => i.from === 'owner' && i.status === 'todo');
}

/** Shape check for a state loaded from disk (deep: every item must be well formed). */
export function isValidState(state) {
  if (!state || typeof state !== 'object' || !Array.isArray(state.items)) return false;
  if (state.task !== null && !(state.task && ID_RE.test(String(state.task.id)))) return false;
  if (state.stall !== undefined && !(Number.isInteger(state.stall) && state.stall >= 0))
    return false;
  if (new Set(state.items.map((i) => i?.id)).size !== state.items.length) return false;
  if (
    state.parked !== undefined &&
    !(
      Array.isArray(state.parked) &&
      state.parked.every((p) => p && ID_RE.test(String(p.task?.id)) && Array.isArray(p.items))
    )
  )
    return false;
  return state.items.every(
    (i) =>
      i &&
      typeof i === 'object' &&
      typeof i.id === 'string' &&
      ID_RE.test(i.id) &&
      STATUSES.includes(i.status) &&
      (i.status !== 'blocked' || NEEDS.includes(i.needs)) &&
      (i.verify === undefined || i.verify === true),
  );
}

/** Pure: returns a new state; never mutates the input. */
/** The visual home of every bud (owner 29.11): one category on top, each square tagged with its real category (`lane`). */
export const LATER = 'Later';
const LEGACY_LATER = 'Development · Later';
export const laneOf = (i) => i.lane ?? (i.stage === LEGACY_LATER ? 'Development' : undefined);
/** Plain "Development" must not exist (owner 29.11): fall back to the feature worked on last, else General. */
const isPlainDev = (st) => /^\s*(development)?\s*$/i.test(String(st ?? ''));
function featureStage(state, st) {
  if (!isPlainDev(st)) return st;
  const last = [...state.items]
    .reverse()
    .map((q) => stageNameOf(q))
    .find((n) => n.startsWith('Development · ') && n !== 'Development · Later');
  return last ?? 'Development · General';
}
/** The title of a bud: its text before the split recipe (`budText`). */
const budTitle = (i) =>
  String(i.text ?? '')
    .split(' | when unlocked')[0]
    .trim();
const PIECE_ID = /\.(spike|design|risk|plan|dev)$/;
/** A bud nobody has split yet: a plain Later request (not a ready piece such as `L.c1.design`, not already decomposed). */
const isWholeBud = (state, i) =>
  !PIECE_ID.test(i.id) &&
  !state.items.some((q) => q.id.startsWith(`${i.id}.`)) &&
  // a lane naming a feature ("Development · X") or another category means the owner already placed it: never split again
  ['Later', 'Development'].includes(laneOf(i) ?? 'Development');
/**
 * Owner 02.12 (R.257): when a bud unlocks, the script itself splits it in the owner's order (Spike only if unclear, Design,
 * Risk, Plan; Build and QA are seeded when the design is approved) so new squares appear by themselves.
 * Nothing here needs the chat to remember it.
 */
function decomposeBud(state, i) {
  const title = budTitle(i);
  const piece = (suffix, stage, label, extra = {}) => ({
    id: `${i.id}.${suffix}`,
    text: `${label}: ${title}`.slice(0, 200),
    kind: 'step',
    status: 'todo',
    stage,
    ...extra,
  });
  // the bud itself is the Design step: approving a design seeds the feature's Build and its QA by script (seedApprovedChain),
  // and a Build created earlier would hold every Design back ("a new design never starts while Development is open")
  i.text = `Design: ${title}`.slice(0, 200);
  i.stage = 'Design';
  return [
    piece('spike', 'Spike', 'Spike (only if unclear)', { optional: true }),
    piece('risk', 'Risk', 'Risk assessment'),
    piece('plan', 'Plan', 'Plan'),
  ];
}
/** A bud that has nothing left to wait for moves into its own category and is split; Later vanishes when the last one is gone. */
function releaseLanes(state) {
  const waiting = state.items.filter((i) => i.locked && i.status === 'todo' && laneOf(i));
  if (!waiting.length) return state;
  const free = waiting.filter((i) => everythingElseClosed(state.items, i));
  if (!free.length) return state;
  const created = [];
  for (const i of free) {
    const whole = isWholeBud(state, i);
    const lane = laneOf(i);
    if (whole) created.push(...decomposeBud(state, i));
    else
      i.stage =
        stageBaseOf(lane) === 'Development' || lane === 'Later'
          ? featureStage(state, lane === 'Later' ? '' : lane)
          : lane;
    delete i.locked;
    // a released bud follows the category order like any step (an `extra` would skip Design and Risk)
    if (i.kind === 'extra') i.kind = 'step';
  }
  state.items.push(...created);
  for (const i of [...free, ...created]) {
    if (
      state.qaPerItem &&
      (devEligible(i) || designEligible(i)) &&
      !state.items.some((q) => q.qaOf === i.id)
    )
      state.items.push(qaItemOf(i));
  }
  return state;
}
/** Nothing waits any more: closed leftovers (a skipped probe) must not keep an empty Later on screen. */
function sweepLater(state) {
  if (!state.items.some((i) => i.locked && i.status === 'todo'))
    for (const i of state.items) if (i.locked && i.status !== 'todo') delete i.locked;
  return state;
}
export function reduce(state, event) {
  const out = reduceCore(state, event);
  return out && Array.isArray(out.items) ? sweepLater(releaseLanes(out)) : out;
}
/** The owner's own word that parks an item in Later. */
export const BUD_WORD_RE = /\bbud\b/i;
function reduceCore(state, event) {
  validateEvent(event);
  // LATER IS SACRED (owner 30.11, hard): a locked (bud) item is never started, finished, blocked, skipped, paused or sent for approval;
  // only `wf unlock` (the owner's word) opens it, and an item is locked only with the owner's own word "bud".
  if (event.item) {
    const it0 = state.items?.find((i) => i.id === event.item);
    if (
      it0?.locked &&
      it0.status === 'todo' &&
      [
        'doing',
        'done',
        'block',
        'skip',
        'na',
        'pause',
        'needapproval',
        'reuse',
        'qacycle',
      ].includes(event.type)
    )
      throw new Error(
        `${it0.id} is locked in Later (bud): nothing may be done with it until the owner's word opens it (wf unlock ${it0.id}); it is never started, skipped or closed`,
      );
  }
  if (
    (event.type === 'lock' || (event.type === 'add' && event.locked)) &&
    !BUD_WORD_RE.test(String(event.ownerWord ?? ''))
  )
    throw new Error(
      'Later takes only what the owner marked with the word "bud" in his message: pass --owner "<his message with bud>"',
    );
  if (event.type === 'lock') {
    const it1 = state.items?.find((i) => i.id === event.item);
    if (it1 && it1.status !== 'todo')
      throw new Error(
        `${it1.id}: only an item that has not been started can be locked (it is ${it1.status})`,
      );
  }
  // opening Later is the owner's word only: `wf unlock <id> --owner "<his words>"` (the automatic release when everything else is closed does not go through this event)
  if (event.type === 'unlock') {
    const it3 = state.items?.find((i) => i.id === event.item);
    if (it3?.locked && String(event.ownerWord ?? '').trim().length < 3)
      throw new Error(
        `${it3.id}: only the owner's word opens Later: pass --owner "<his words>" to wf unlock`,
      );
  }
  if (
    event.type === 'add' &&
    !event.locked &&
    stageBaseOf(String(event.stage ?? '')).toLowerCase() === 'later'
  )
    throw new Error('Later takes only locked items the owner marked with "bud" (wf bud)');
  if (
    event.type === 'restage' &&
    stageBaseOf(String(event.stage ?? '')).toLowerCase() === 'later'
  ) {
    const it2 = state.items?.find((i) => i.id === event.item);
    if (it2 && !it2.locked)
      throw new Error(
        `${it2.id}: an item goes to Later only through the owner's word "bud", never by restage`,
      );
  }
  const next = { ...state, items: state.items.map((i) => ({ ...i })) };
  // Owner queue operations carry the inbox entry id as `ref`: applying the same entry twice does nothing.
  if (
    ['enqueue', 'qedit', 'qmove', 'qup', 'qcancel', 'na', 'answer', 'dismissq'].includes(
      event.type,
    ) &&
    event.ref
  ) {
    if ((state.applied ?? []).includes(event.ref)) return next;
    next.applied = [...(state.applied ?? []), event.ref].slice(-300);
  }
  switch (event.type) {
    case 'start':
      return {
        task: {
          id: event.task,
          title: event.title ?? '',
          ...(event.summary ? { summary: cleanSummary(event.summary) } : {}),
          ts: event.ts,
        },
        items: [],
        stall: 0,
        parked: state.parked ?? [],
      };
    case 'also': {
      gateTaskSwitch(state, event);
      // Parallel or sequential work in one chat: the current task is parked, never lost.
      const parked = [...(state.parked ?? [])];
      if (state.task) {
        if (state.task.id === event.task || parked.some((p) => p.task.id === event.task))
          throw new Error(`task exists: ${event.task}`);
        parked.push({
          task: state.task,
          items: state.items,
          stall: state.stall ?? 0,
          ...(state.qaPerItem ? { qaPerItem: true } : {}),
          ...(state.questions?.length ? { questions: state.questions } : {}),
        });
      }
      return {
        task: {
          id: event.task,
          title: event.title ?? '',
          ...(event.summary ? { summary: cleanSummary(event.summary) } : {}),
          ts: event.ts,
        },
        items: [],
        stall: 0,
        parked,
      };
    }
    case 'chat': {
      // The Claude chat this task lives in; the widget's Start/Finish buttons open it before sending.
      const url = String(event.text).trim();
      if (!state.task) throw new Error('no active task');
      if (!event.task || event.task === state.task.id)
        return { ...next, task: { ...state.task, chat: url } };
      const parked = (state.parked ?? []).map((p) =>
        p.task.id === event.task ? { ...p, task: { ...p.task, chat: url } } : p,
      );
      if (!parked.some((p) => p.task.id === event.task)) throw new Error(`no task: ${event.task}`);
      return { ...next, parked };
    }
    case 'summary': {
      // Short widget description of the active task (or a parked one): the card shows it under the title.
      const text = cleanSummary(event.text);
      if (!state.task) throw new Error('no active task');
      if (!event.task || event.task === state.task.id)
        return { ...next, task: { ...state.task, summary: text } };
      const parked = (state.parked ?? []).map((p) =>
        p.task.id === event.task ? { ...p, task: { ...p.task, summary: text } } : p,
      );
      if (!parked.some((p) => p.task.id === event.task)) throw new Error(`no task: ${event.task}`);
      return { ...next, parked };
    }
    case 'switch': {
      gateTaskSwitch(state, event);
      const parked = [...(state.parked ?? [])];
      const at = parked.findIndex((p) => p.task.id === event.task);
      if (at < 0) throw new Error(`no parked task: ${event.task}`);
      const [target] = parked.splice(at, 1);
      if (state.task)
        parked.push({
          task: state.task,
          items: state.items,
          stall: state.stall ?? 0,
          ...(state.qaPerItem ? { qaPerItem: true } : {}),
          ...(state.questions?.length ? { questions: state.questions } : {}),
        });
      return {
        task: target.task,
        items: target.items,
        stall: target.stall ?? 0,
        ...(target.qaPerItem ? { qaPerItem: true } : {}),
        ...(target.questions?.length ? { questions: target.questions } : {}),
        parked,
      };
    }
    case 'add':
      if (next.items.some((i) => i.id === event.item))
        throw new Error(`item exists: ${event.item}`);
      if (
        stageBaseOf(String(event.stage ?? '')).toLowerCase() === 'development qa' &&
        !/^dev-qa\.[123]$/.test(String(event.item))
      )
        throw new Error(`${event.item}: only QA items live in Development QA (owner 29.11)`);
      if (!event.locked) {
        const mm = categoryMismatch(
          event.text,
          guessStage({ id: event.item, text: event.text, stage: event.stage }),
        );
        if (mm)
          throw new Error(
            `${event.item}: the text says «${mm.want}» but the item is filed in «${mm.have}»; file it in the ${mm.want} category (--stage ${mm.want}), not in a Development feature (owner 30.11)`,
          );
      }
      // plain "Development" must not exist (owner 29.11, R.139/R.160): build work always lives under a feature
      if (event.amends && !event.stage && !event.locked) {
        const base = next.items.find((i) => i.id === event.amends);
        if (base?.stage) event = { ...event, stage: base.stage };
      }
      if (
        !event.locked &&
        guessStage({ id: event.item, text: event.text, stage: event.stage }) === 'Development'
      )
        event = { ...event, stage: featureStage(next, '') };
      next.items.push({
        id: event.item,
        text: event.text ?? '',
        kind: event.kind,
        status: 'todo',
        ...(event.verify ? { verify: true } : {}),
        ...(event.optional ? { optional: true } : {}),
        ...(event.locked ? { locked: true } : {}),
        ...(event.lane ? { lane: String(event.lane).slice(0, 40) } : {}),
        ...(typeof event.feature === 'string' && event.feature
          ? { feature: event.feature.slice(0, 40) }
          : {}),
        ...(event.probe ? { probe: true } : {}),
        ...(event.amends && next.items.some((i) => i.id === event.amends)
          ? { amends: String(event.amends) }
          : {}),
        ...(event.locked && event.lane
          ? { stage: LATER }
          : event.stage
            ? { stage: String(event.stage).slice(0, 40) }
            : {}),
      });
      if (
        !event.locked &&
        !DOWNSTREAM_BASES.has(stageBaseOf(guessStage(next.items[next.items.length - 1])))
      )
        next.lastAdd = Math.max(next.lastAdd ?? 0, event.ts);
      {
        const added = next.items[next.items.length - 1];
        // blockers first (owner 29.11): work that only the owner's cpd can prove is marked blocked the moment it exists
        if (
          !added.locked &&
          !added.optional &&
          ['CI', 'Deploy test', 'Deploy prod'].includes(stageBaseOf(guessStage(added)))
        ) {
          added.status = 'blocked';
          added.needs = 'cpd';
          added.reason = "waits for the owner's cpd (push and deploy)";
          added.autoBlocked = true;
        }
        if (
          next.qaPerItem &&
          !added.amends && // an amendment (owner 30.11: design comments are amendments) is covered by the QA of the item it extends
          (devEligible(added) || designEligible(added)) &&
          !next.items.some((i) => i.qaOf === added.id)
        )
          next.items.push(qaItemOf(added));
      }
      return next;
    case 'qapolicy': {
      // turn per-item QA on for a running task and backfill it for open items and recently finished ones
      next.qaPerItem = true;
      const since = Number(event.since ?? 0);
      for (const d of [...next.items]) {
        if (!(devEligible(d) || designEligible(d)) || next.items.some((i) => i.qaOf === d.id))
          continue;
        if (
          d.status === 'todo' ||
          d.status === 'doing' ||
          (d.status === 'done' && (d.doneAt ?? 0) >= since)
        )
          next.items.push(qaItemOf(d));
      }
      return next;
    }
    case 'weak': {
      // weak-spot registry (owner 29.11): every problem found is kept so the widget can later correct itself
      const list = [...(state.weak ?? [])];
      const n = list.reduce((m, w) => Math.max(m, Number(/^W\.(\d+)$/.exec(w.id)?.[1] ?? 0)), 0);
      const text = String(event.text ?? '')
        .trim()
        .slice(0, 400);
      if (!text) throw new Error('weak needs a text');
      list.push({
        id: `W.${n + 1}`,
        text,
        source: String(event.source ?? 'owner').slice(0, 40),
        ...(event.item ? { item: String(event.item).slice(0, 40) } : {}),
        status: 'open',
        foundAt: event.ts,
      });
      return { ...next, weak: list.slice(-200) };
    }
    case 'weakfix': {
      const list = (state.weak ?? []).map((w) => ({ ...w }));
      const w = list.find((x) => x.id === event.weak);
      if (!w) throw new Error(`unknown weak spot: ${event.weak}`);
      w.status = 'fixed';
      w.fix = String(event.evidence ?? '')
        .trim()
        .slice(0, 300);
      w.fixedAt = event.ts;
      return { ...next, weak: list };
    }
    case 'canvas': {
      // design items link to their canvas boards (owner 29.11): any status, nothing else changes
      const item = findItem(next, event.item);
      const link = String(event.link ?? '')
        .trim()
        .slice(0, 300);
      if (!link) throw new Error('canvas needs a link or board ids');
      item.canvas = link;
      // owner 30.11: every build/QA square of a design carries the same canvas link, so UI work is always compared with the boards
      for (const o of next.items)
        if (
          o.designOf === item.id ||
          o.qaOf === item.id ||
          (o.qaOf && next.items.find((x) => x.id === o.qaOf)?.designOf === item.id)
        )
          o.canvas = link;
      return next;
    }
    case 'unstart': {
      // doing -> todo: a started item that must wait (owner order rule); nothing else changes
      const item = findItem(next, event.item);
      assertFrom(item, ['doing'], event.type);
      item.status = 'todo';
      delete item.note;
      delete item.pct;
      return next;
    }
    case 'na': {
      const item = findItem(next, event.item);
      assertFrom(item, ['skipped', 'todo', 'doing', 'blocked'], event.type);
      if (
        isQaItem(item) &&
        !(
          event.force === true &&
          typeof event.ownerWord === 'string' &&
          event.ownerWord.trim().length >= 5
        )
      )
        throw new Error(
          `${item.id}: QA is never skipped or not needed (owner 29.11): run it and close it with evidence`,
        );
      if (item.status !== 'skipped') {
        // not applicable straight from open work (owner 29.11): becomes skipped with the reason kept
        item.status = 'skipped';
        delete item.paused;
        item.skipReason = String(event.reason ?? 'not applicable').slice(0, 200);
      }
      item.na = true;
      // its live-QA square never ran and never will: it goes with the item that is not needed, otherwise it holds the line
      // and the next item can never start (owner 30.11: queued items must flow into In progress seamlessly)
      if (!isQaItem(item))
        next.items = next.items.filter(
          (q) => !(isQaItem(q) && q.qaOf === item.id && q.status === 'todo' && !q.note),
        );
      return next;
    }
    case 'reuse': {
      // an outdated finished step whose earlier run still covers the task (a later real run, or the change cannot touch it):
      // it counts as current again, with the reason kept on the item
      const item = findItem(next, event.item);
      if (item.status !== 'done') throw new Error(`${item.id}: only a finished step can be reused`);
      if (!String(event.reason ?? '').trim()) throw new Error('reuse needs a reason');
      // a CI or deploy proof of an older commit says nothing about newer code (owner 29.11): only a real cpd re-proves it
      if (CPD_BASES.has(stageBaseOf(guessStage(item))))
        throw new Error(
          `${item.id}: CI and deploy steps are never reused; wf reopen it and let a real cpd prove it`,
        );
      item.doneAt = event.ts;
      item.reused = String(event.reason).trim().slice(0, 200);
      return next;
    }
    case 'needapproval': {
      const item = findItem(next, event.item);
      item.needsApproval = {
        reason: String(
          String(event.reason ?? '').trim() || 'design not approved by the owner',
        ).slice(0, 160),
        at: event.ts,
      };
      return next;
    }
    case 'approve': {
      const item = findItem(next, event.item);
      if (!item.needsApproval) throw new Error(`${item.id}: nothing to approve`);
      if (!(typeof event.ownerWord === 'string' && event.ownerWord.trim().length >= 5))
        throw new Error(`${item.id}: approval needs the owner's own words (--owner "<quote>")`);
      delete item.needsApproval;
      item.approved = { at: event.ts, word: event.ownerWord.trim().slice(0, 160) };
      seedApprovedChain(next, item);
      return next;
    }
    case 'pause': {
      // Paused (owner 30.11): the item keeps running status "doing" but waits for the owner's ANSWER to a question
      const item = findItem(next, event.item);
      if (item.status !== 'doing')
        throw new Error(`${item.id}: only an item in progress can be paused`);
      item.paused = {
        reason: String(String(event.reason ?? '').trim() || 'needs the owner answer').slice(0, 160),
        at: event.ts,
      };
      return next;
    }
    case 'resume': {
      const item = findItem(next, event.item);
      if (!item.paused) throw new Error(`${item.id}: not paused`);
      delete item.paused;
      return next;
    }
    case 'qacycle': {
      // Development QA runs in CYCLES until the verifier says PASS (owner 29.11, hard): every cycle is recorded; a FAIL keeps the item in progress
      // with the defects on its card, and the item can be closed only when the LAST cycle is a PASS
      const item = findItem(next, event.item);
      if (!(isQaItem(item) || /^dev-qa\.\d$/i.test(item.id)))
        throw new Error(`${item.id}: qa cycles apply to Development QA items only`);
      if (item.status === 'done') throw new Error(`${item.id}: already closed`);
      if (item.status !== 'doing')
        throw new Error(
          `${item.id}: start it first (wf doing ${item.id}); cycles run on the QA item in progress`,
        );
      const verdict = String(event.verdict ?? '').toUpperCase();
      if (!['PASS', 'FAIL'].includes(verdict))
        throw new Error('qa-cycle needs --verdict PASS or FAIL');
      const defects = String(event.text ?? '')
        .trim()
        .slice(0, 300);
      if (verdict === 'FAIL' && !defects)
        throw new Error('a FAIL cycle needs the defects (text after the item id)');
      item.qaCycles = [
        ...(item.qaCycles ?? []),
        { n: (item.qaCycles?.length ?? 0) + 1, verdict, defects, ts: event.ts },
      ];
      if (item.status !== 'doing') item.status = 'doing';
      item.note =
        verdict === 'FAIL'
          ? `QA cycle ${item.qaCycles.length} FAILED: ${defects}`.slice(0, 160)
          : `QA cycle ${item.qaCycles.length} PASS`;
      item.noteAt = event.ts;
      return next;
    }
    case 'note': {
      // a live one-line description of what is being done right now (shown on the In progress card)
      const item = findItem(next, event.item);
      const t = String(event.text ?? '')
        .trim()
        .slice(0, 160);
      if (t) item.note = t;
      else delete item.note;
      // an automatic note (watchdog) never counts as the chat's own report: noteAt and the step progress stay as they were
      if (event.auto) {
        item.autoNote = true;
        return next;
      }
      delete item.autoNote;
      item.noteAt = event.ts;
      // live progress of this one step, reported by the chat (0-100); the In progress card bar follows it
      if (event.pct !== undefined)
        item.pct = Math.max(0, Math.min(100, Math.round(Number(event.pct) || 0)));
      return next;
    }
    case 'lock': {
      findItem(next, event.item).locked = true;
      return next;
    }
    case 'unlock': {
      const it = findItem(next, event.item);
      delete it.locked;
      if (it.stage === LATER || it.stage === LEGACY_LATER)
        it.stage = featureStage(next, laneOf(it) ?? 'Development');
      return next;
    }
    case 'need': {
      const item = findItem(next, event.item);
      delete item.optional;
      return next;
    }
    case 'doing': {
      const item = findItem(next, event.item);
      // an outdated finished item goes back to "in progress" while it is proven again
      const outdated = item.status === 'done' && staleItems(next).some((i) => i.id === item.id);
      if (!outdated) assertFrom(item, ['todo', 'doing', 'blocked'], event.type);
      if (item.status === 'todo' && isLockedNow(next.items, item))
        throw new Error(
          `${item.id} is locked (bud): it starts only when all other work is closed. Close or skip the rest, or wf unlock ${item.id}.`,
        );
      // blocking an item first and then starting it must not skip the order either (verifier finding, owner 29.11)
      if (item.status === 'todo' || item.status === 'blocked') gateOrder(next, item, event);
      item.status = 'doing';
      // the live note belongs to the work being done: a new start clears the old one unless it brings its own
      if (typeof event.note === 'string' && event.note.trim())
        item.note = event.note.trim().slice(0, 160);
      item.noteAt = event.ts;
      delete next.boundary;
      return next;
    }
    case 'done': {
      const item = findItem(next, event.item);
      // an item blocked automatically at creation (waits for cpd) is closed by the real run directly
      if (item.status === 'blocked' && item.autoBlocked) {
        item.status = 'todo';
        delete item.autoBlocked;
      }
      // done -> done is a re-run: a downstream item that went outdated is proven again with fresh evidence
      // CI and deploy items are proven only by a real run through `cpd`, never by a local re-run of unit tests
      if (item.status === 'done' && !event.viaCpd && CPD_BASES.has(stageBaseOf(guessStage(item))))
        throw new Error(
          `${item.id}: outdated ${stageBaseOf(guessStage(item))} item is proven again only by a real cpd run`,
        );
      assertFrom(item, ['todo', 'doing', 'done'], event.type);
      // a proof is valid only for finished code: a re-run of a downstream step waits for the open work before it too
      if (item.status === 'todo' && isLockedNow(next.items, item))
        throw new Error(
          `${item.id} is locked (bud): it starts only when all other work is closed. Close or skip the rest, or wf unlock ${item.id}.`,
        );
      // work started before the previous item finished is closed only after that item's live QA (verifier finding)
      if (
        item.status === 'doing' &&
        next.qaPerItem &&
        !isQaItem(item) &&
        stageBaseOf(guessStage(item)) === 'Development'
      ) {
        const open = qaHoldingLine(next).filter((q) => q.qaOf !== item.id);
        if (open.length)
          throw new Error(
            `${item.id}: live QA of the finished item is still open (${open.map((q) => q.id).join(', ')}); close it before this one`,
          );
      }
      if (
        item.status === 'todo' ||
        (item.status === 'done' && DOWNSTREAM_BASES.has(stageBaseOf(guessStage(item))))
      )
        gateOrder(next, item, event);
      if (item.verify && event.verdict !== 'PASS') {
        throw new Error(
          `${item.id} потребує незалежної перевірки з вердиктом PASS (--verdict <файл>)`,
        );
      }
      assertDevQaEvidence(item, event, next);
      item.status = 'done';
      delete item.paused;
      item.doneAt = event.ts;
      item.evidence = event.evidence;
      delete item.outdated;
      // a design closed without the owner's word waits for his approval: the feature it belongs to is blocked meanwhile (owner 29.11, R.158)
      if (
        stageBaseOf(guessStage(item)) === 'Design' &&
        !item.approved &&
        !/approv|затверд|схвал/i.test(String(event.evidence ?? ''))
      )
        item.needsApproval = {
          reason: 'design closed without a recorded owner approval',
          at: event.ts,
        };
      // a re-verification closes with its own fresh proof; it never counts as new code under the downstream proofs
      const wasReverify = item.reverify === true;
      delete item.reverify;
      delete item.reverifyAt;
      next.stall = 0;
      // the live QA of a finished item is armed for good: nothing done to the item afterwards (drop, reopen, unblock, skip) frees the line
      for (const q of next.items) if (q.qaOf === item.id && q.qaKind !== 'design') q.armed = true;
      // Finished development changes the code under every proof downstream of it (tests, gates, CI, deploys):
      // those must be proven again, so a closed feature step makes them outdated just as a new step does.
      if (!item.locked && !wasReverify && !DOWNSTREAM_BASES.has(stageBaseOf(guessStage(item)))) {
        next.lastAdd = Math.max(next.lastAdd ?? 0, event.ts);
        // owner rule 29.11: every finished development item goes through Development QA before the next one starts
        if (!next.qaPerItem) next.qaPending = true;
      }
      if (/^dev-qa\.3$/i.test(item.id)) next.qaPending = false;
      // The last open item of a category closed: the one moment a pause is allowed (the stop hook reads this).
      const mine = stageNameOf(item);
      if (!next.items.some((i) => stageNameOf(i) === mine && isOpen(i)))
        next.boundary = { stage: mine };
      return next;
    }
    case 'block': {
      const item = findItem(next, event.item);
      assertFrom(item, ['todo', 'doing', 'blocked'], event.type);
      item.status = 'blocked';
      delete item.paused;
      item.needs = event.needs;
      item.reason = event.reason ?? '';
      return next;
    }
    case 'skip': {
      const item = findItem(next, event.item);
      assertFrom(item, ['todo', 'doing', 'blocked'], event.type);
      if (
        isQaItem(item) &&
        !(
          event.force === true &&
          typeof event.ownerWord === 'string' &&
          event.ownerWord.trim().length >= 5
        )
      )
        throw new Error(
          `${item.id}: QA is never skipped or not needed (owner 29.11): run it and close it with evidence`,
        );
      item.status = 'skipped';
      delete item.paused;
      item.reason = event.reason;
      // na: really not needed for this task (crossed out, counts as done); otherwise a skipped step is still wanted (yellow)
      if (event.na === true) item.na = true;
      else delete item.na;
      delete item.needs;
      // its live-QA square never ran and never will: it goes with the skipped item (owner 29.11: QA either exists and is proven, or does not exist)
      if (!isQaItem(item))
        next.items = next.items.filter(
          (q) => !(isQaItem(q) && q.qaOf === item.id && q.status === 'todo' && !q.note),
        );
      return next;
    }
    case 'reopen': {
      // a finished downstream step whose proof does not cover the current code (e.g. CI or deploy of an older commit):
      // it turns outdated (done, grey, "re-run") until a real run proves it again; the old proof stays as `was`
      const item = findItem(next, event.item);
      assertFrom(item, ['done'], event.type);
      if (!String(event.reason ?? '').trim()) throw new Error('reopen needs a reason');
      item.was = String(item.evidence ?? item.was ?? '').slice(0, 200);
      item.outdated = true;
      item.reason = String(event.reason).trim().slice(0, 200);
      delete item.reused;
      return next;
    }
    case 'unblock': {
      const item = findItem(next, event.item);
      assertFrom(item, ['blocked'], event.type);
      item.status = 'todo';
      delete item.needs;
      delete item.reason;
      return next;
    }
    case 'retext': {
      const item = findItem(next, event.item);
      item.text = String(event.text ?? '').slice(0, 300);
      return next;
    }
    case 'enqueue': {
      if (next.items.some((i) => i.clientId === event.clientId)) return next; // idempotent: a repeat is a no-op
      const n = next.items.reduce((m, i) => {
        const q = /^Q\.(\d+)$/.exec(i.id);
        return q ? Math.max(m, Number(q[1])) : m;
      }, 0);
      next.items.push({
        id: `Q.${n + 1}`,
        text: cleanQueueText(event.text),
        kind: 'step',
        status: 'todo',
        stage: queueStage(event.stage),
        from: 'owner',
        clientId: event.clientId,
      });
      next.lastAdd = Math.max(next.lastAdd ?? 0, event.ts);
      return next;
    }
    case 'ask': {
      const list = [...(state.questions ?? [])];
      const n = list.reduce((m, q) => {
        const k = /^ASK\.(\d+)$/.exec(q.id);
        return k ? Math.max(m, Number(k[1])) : m;
      }, 0);
      if (event.item && !ID_RE.test(event.item)) throw new Error('ask: bad item id');
      const options = cleanOptions(event.options);
      list.push({
        id: `ASK.${n + 1}`,
        text: cleanQuestion(event.text),
        ...(options.length ? { options } : {}),
        ...(event.item ? { item: event.item } : {}),
        status: 'open',
        askedAt: event.ts,
      });
      return { ...next, questions: list };
    }
    case 'reverify': {
      // owner 29.11: a finished Development, Design QA or Development QA item is verified again with the QA tools.
      // The dev item, its live-QA item and its own Design QA item are flagged at once (only that trio); each goes back to done by its own proof.
      const target = findItem(next, event.item);
      assertFrom(target, ['done'], event.type);
      const base = stageBaseOf(guessStage(target));
      if (!['Development', 'Design QA', 'Development QA'].includes(base))
        throw new Error(
          `${target.id}: only Development, Design QA and Development QA items are re-verified`,
        );
      // owner 29.11: only the trio tied to the pressed square: the dev item, its live QA and its own Design QA
      const root = target.qaOf ?? target.id;
      const group = new Set([target.id, root]);
      for (const q of next.items) if (q.qaOf === root) group.add(q.id);
      for (const i of next.items) {
        if (!group.has(i.id) || i.status !== 'done') continue;
        i.was = String(i.evidence ?? i.was ?? '').slice(0, 200);
        i.reverify = true;
        i.reverifyAt = event.ts;
      }
      return next;
    }
    case 'rerunreq': {
      // the owner pressed Re-run on an outdated or blocked step: the journal keeps the request, wf inbox starts the re-proof
      findItem(next, event.item);
      return next;
    }
    case 'answer':
    case 'dismissq': {
      const list = (state.questions ?? []).map((q) => ({ ...q }));
      const q = list.find((x) => x.id === event.question);
      if (!q) throw new Error(`unknown question: ${event.question}`);
      if (q.status !== 'open') return next; // already settled: a repeat is a no-op
      if (event.type === 'answer') {
        q.status = 'answered';
        q.answer = cleanQuestion(event.text);
        q.via = ['widget', 'chat', 'dashboard'].includes(event.via) ? event.via : 'chat';
      } else q.status = 'dismissed';
      q.answeredAt = event.ts;
      return { ...next, questions: list };
    }
    case 'qedit': {
      const item = findItem(next, event.item);
      assertFrom(item, ['todo'], event.type);
      item.text = cleanQueueText(event.text) || item.text;
      return next;
    }
    case 'qmove': {
      const item = findItem(next, event.item);
      assertFrom(item, ['todo'], event.type);
      item.stage = queueStage(event.stage);
      return next;
    }
    case 'qup': {
      const item = findItem(next, event.item);
      assertFrom(item, ['todo'], event.type);
      const at = next.items.indexOf(item);
      const prev = next.items
        .slice(0, at)
        .map((x, k) => [x, k])
        .reverse()
        .find(([x]) => stageNameOf(x) === stageNameOf(item));
      if (prev) {
        next.items.splice(at, 1);
        next.items.splice(prev[1], 0, item);
      }
      return next;
    }
    case 'qcancel': {
      const item = findItem(next, event.item);
      assertFrom(item, ['todo'], event.type);
      if (item.from !== 'owner') throw new Error(`${item.id} is not a queued owner item`);
      next.items = next.items.filter((i) => i !== item);
      return next;
    }
    case 'drop': {
      // owner-requested removal of a junk item (e.g. one filed from a non-task message); a finished item with proof stays
      const item = findItem(next, event.item);
      if (item.status === 'done' && !event.force)
        throw new Error(
          `${item.id} is done with proof; it cannot be dropped (owner may pass --force for an abandoned idea)`,
        );
      // the subject of an open live QA is not dropped either (it would orphan the QA and free the line)
      if (
        next.items.some(
          (q) => isQaItem(q) && q.qaOf === item.id && q.status !== 'done' && q.armed === true,
        ) &&
        !(typeof event.ownerWord === 'string' && event.ownerWord.trim().length >= 5)
      )
        throw new Error(
          `${item.id}: its live QA is still open; drop needs --owner "<owner's words>"`,
        );
      // an open QA item is never dropped to free the line: only with the owner's own words (verifier finding, owner 29.11)
      if (
        isQaItem(item) &&
        item.status !== 'done' &&
        !(typeof event.ownerWord === 'string' && event.ownerWord.trim().length >= 5)
      )
        throw new Error(
          `${item.id}: open QA is never dropped (owner 29.11): run it and close it with evidence, or pass --owner "<owner's words>"`,
        );
      next.items = next.items.filter((i) => i !== item);
      return next;
    }
    case 'dropqa': {
      // smart clean-up of QA squares auto-created for work that was finished long ago (never for fresh work, never a QA in progress)
      const cut = event.ts - Math.max(1, Number(event.hours ?? 4) || 4) * 3600_000;
      const subject = (q) => next.items.find((d) => d.id === q.qaOf);
      const before = next.items.length;
      next.items = next.items.filter(
        (q) =>
          !(
            isQaItem(q) &&
            q.status === 'todo' &&
            !q.note &&
            // a QA of a skipped item must not exist (owner 29.11: never skipped QA, so none for work that never ran)
            (subject(q)?.status === 'skipped' ||
              (subject(q)?.status === 'done' && (subject(q).doneAt ?? event.ts) < cut))
          ),
      );
      next.lastDropped = before - next.items.length;
      return next;
    }
    case 'restage': {
      const item = findItem(next, event.item);
      if (
        stageBaseOf(String(event.stage ?? '')).toLowerCase() === 'development qa' &&
        !isQaItem(item) &&
        !/^dev-qa\.[123]$/.test(item.id)
      )
        throw new Error(
          `${item.id}: only QA items live in Development QA; restaging build work there would skip the order (owner 29.11)`,
        );
      if (isPlainDev(event.stage))
        throw new Error(
          `${item.id}: plain Development does not exist; use "Development · <feature>" (owner 29.11)`,
        );
      {
        const mm = categoryMismatch(item.text, event.stage);
        if (mm)
          throw new Error(
            `${item.id}: the text says «${mm.want}», so it cannot be restaged to «${mm.have}» (owner 30.11)`,
          );
      }
      item.stage = String(event.stage ?? '').slice(0, 40);
      return next;
    }
    case 'unskip': {
      const item = findItem(next, event.item);
      assertFrom(item, ['skipped'], event.type);
      item.status = 'todo';
      delete item.reason;
      delete item.na;
      delete item.skipReason;
      return next;
    }
    case 'heartbeat':
      next.stall = (next.stall ?? 0) + 1;
      return next;
    case 'watchdog':
      if (!ID_RE.test(event.trigger ?? '')) throw new Error('watchdog needs the scheduled task id');
      next.watchdog = { trigger: String(event.trigger), at: event.ts };
      return next;
    default:
      return next;
  }
}

/**
 * owner 02.12 (R.261/R.262, simplified at the owner's word): a step with no screen is closed with "no UI" plus a named
 * test, log or commit that shows the live behaviour; the independent verifier is no longer demanded for it. Evidence that
 * reports a failure never counts.
 */
export function hasNoUiProof(ev) {
  const t = String(ev ?? '');
  const failed = /\bfail(?:ed|s|ure)?\b/i.test(t) && !/\b(?:0|no|zero|without)\s+fail/i.test(t);
  return (
    !failed && /no[- ]ui\b/i.test(t) && /\btests?\b|vitest|\blog\b|commit [0-9a-f]{7}/i.test(t)
  );
}

/**
 * Development QA is proven on the LIVE app, never on tests alone (owner, 29.11): the proof must name screenshots,
 * and the closing step must carry the independent verifier's PASS.
 */
function assertDevQaEvidence(item, event, state) {
  if (stageBaseOf(guessStage(item)) !== 'Development QA') return;
  const last = (item.qaCycles ?? []).at(-1);
  if (last && last.verdict !== 'PASS')
    throw new Error(
      `${item.id}: QA cycle ${last.n} FAILED (${last.defects}); fix, run the live check again and record wf qa-cycle ${item.id} --verdict PASS before closing`,
    );
  const ev = String(event.evidence ?? '');
  // owner 02.12 (R.243): a step that has no screen cannot be proven by screenshots; it is proven by tests/logs/commit and the independent verifier's PASS, and the evidence says so
  if (hasNoUiProof(ev)) return;
  if (!/screens?|screenshot|\.png|shots?/i.test(ev))
    throw new Error(
      `${item.id}: Development QA is proven on the live app: name the screenshots in --evidence`,
    );
  // owner 29.11: Design QA passing does not excuse Development QA from the designs; the live screenshot is compared with the approved canvas board
  if (
    (isQaItem(item) || /^dev-qa\.[12]$/i.test(item.id)) &&
    !/design|board|canvas|no[- ]ui/i.test(ev)
  )
    throw new Error(
      `${item.id}: compare the live screenshots with the approved design board and name it in --evidence (or "no UI" when there is none)`,
    );
  if ((/^dev-qa\.3$/i.test(item.id) || isQaItem(item)) && !(/verif/i.test(ev) && /PASS/.test(ev)))
    throw new Error(`${item.id}: needs the independent verifier's PASS verdict in --evidence`);
  if (/^dev-qa\.3$/i.test(item.id)) {
    // later work never makes dev-qa.1/.2 outdated (owner 29.11): they only have to be done
    const stale = ['dev-qa.1', 'dev-qa.2'].filter((id) => {
      const o = state.items.find((i) => i.id === id);
      return !o || o.status !== 'done';
    });
    if (stale.length)
      throw new Error(`${item.id}: first finish ${stale.join(', ')} on the live app`);
  }
}

/**
 * One task at a time (owner 29.11, hard): while the active task still has a step in progress, an owner request waiting in
 * the queue or a step being proven again, no other task is started or switched to. Creating and amending steps stays allowed.
 * Only the owner's own words (--force --owner "<quote>") lift it.
 */
export function taskSwitchBlockers(state) {
  const items = state.items ?? [];
  const out = [];
  const doing = items.filter((i) => i.status === 'doing');
  if (doing.length) out.push(`in progress: ${doing.map((i) => i.id).join(', ')}`);
  const rv = items.filter((i) => i.status === 'done' && i.reverify === true);
  if (rv.length) out.push(`re-verifying: ${rv.map((i) => i.id).join(', ')}`);
  const queued = items.filter((i) => i.from === 'owner' && i.status === 'todo' && !i.locked);
  if (queued.length) out.push(`in queue: ${queued.map((i) => i.id).join(', ')}`);
  return out;
}

function gateTaskSwitch(state, event) {
  if (!state.task || event.task === state.task.id) return;
  if (
    event.force === true &&
    typeof event.ownerWord === 'string' &&
    event.ownerWord.trim().length >= 5
  )
    return;
  const b = taskSwitchBlockers(state);
  if (b.length)
    throw new Error(
      `${state.task.id} is not finished (${b.join('; ')}): finish it before starting or switching to ${event.task}. You may create the new task's steps with wf add, but not run it (owner 29.11)`,
    );
}

/** Bullet-proof bookkeeping (owner 30.11): an owner request (R.n) whose work already shipped is closed by its commit proof,
 * even while an approval stop holds the other work and even when the request was filed under Design (no new design is drawn). */
export const isShippedOwnerRequest = (item, event) =>
  /^R\.\d+$/.test(String(item?.id ?? '')) &&
  event?.type === 'done' &&
  /\b[0-9a-f]{7,40}\b/.test(String(event.evidence ?? ''));

function gateOrder(state, item, event) {
  if (isShippedOwnerRequest(item, event)) return;
  // --force skips the order only with the owner's own words (--owner "<quote>"): the model can no longer wave it through (owner 29.11)
  if (
    event.force === true &&
    typeof event.ownerWord === 'string' &&
    event.ownerWord.trim().length >= 5
  )
    return;
  if (item.probe) return;
  const blockedBy = approvalBlocking(state, item);
  if (blockedBy)
    throw new Error(
      `${item.id}: ${blockedBy.id} requires the owner's approval first (${blockedBy.needsApproval.reason}); ALL work stops until \`wf approve ${blockedBy.id} --owner "<quote>"\``,
    );
  const base = stageBaseOf(guessStage(item));
  // Development QA is the quality brake after every development item (owner, 29.11, hard): the next development item,
  // and every downstream proof, waits until the live QA of the previous one gave PASS (dev-qa.3).
  if (item.qaKind === 'design' && developmentRunning(state.items))
    throw new Error(
      `${item.id}: Design QA needs the built feature; finish the development first, then compare it with the design`,
    );
  if (isQaItem(item)) {
    // its own item must be finished first; QA of one item does not wait for unrelated categories
    if (state.items.find((d) => d.id === item.qaOf)?.status !== 'done')
      throw new Error(`${item.id}: finish ${item.qaOf} first, then its live QA runs`);
    return;
  }
  if (base === 'Design') {
    const open = developmentOpen(state).filter((i) => i.id !== item.id);
    if (open.length)
      throw new Error(
        `${item.id}: a new design never starts while Development or Development QA is open (${open
          .map((i) => i.id)
          .slice(0, 5)
          .join(', ')}). Finish and QA them first.`,
      );
  }
  if (state.qaPerItem && base !== 'Development QA') {
    const open = qaHoldingLine(state);
    if (open.length)
      throw new Error(
        `${item.id}: live QA of the finished item is still open (${open.map((q) => q.id).join(', ')}). Run it on the live app (screenshots, verifier PASS), and only then the next item.`,
      );
  }
  if (!state.qaPerItem && state.qaPending && base !== 'Development QA') {
    throw new Error(
      `${item.id}: Development QA ще не дало PASS для попереднього пункту розробки. Пройди dev-qa.1 → dev-qa.2 → dev-qa.3 на живому застосунку (скріни, верифікатор PASS), і лише потім наступний пункт.`,
    );
  }
  if (base === 'Development QA') {
    const stages = stageList(state.items).filter((st) => stageBaseOf(st) !== 'Development QA');
    const before = stages.slice(
      0,
      stages.findIndex((st) => stageBaseOf(st) === 'Development'),
    );
    const open = state.items.filter(
      (i) =>
        before.includes(stageNameOf(i)) &&
        isOpen(i) &&
        !isHidden(i) &&
        !i.locked &&
        !waitingDesignQa(state.items, i) &&
        // an unstarted new design never holds back QA of finished development (technical debt first)
        !(stageBaseOf(stageNameOf(i)) === 'Design' && i.status === 'todo'),
    );
    if (open.length)
      throw new Error(
        `${item.id}: категорія «${stageNameOf(open[0])}» ще не закрита (${open
          .map((i) => i.id)
          .slice(0, 5)
          .join(', ')}).`,
      );
    return;
  }
  // a live run of a downstream stage is real work happening now: the widget must show it, not hide it behind the order
  if (event.live === true && DOWNSTREAM_BASES.has(stageBaseOf(guessStage(item)))) return;
  const b = blockingStage(state.items, item);
  if (b)
    throw new Error(
      `${item.id} (${stageNameOf(item)}) не можна починати: категорія «${b.stage}» ще не закрита (${b.ids.slice(0, 5).join(', ')}). Спершу заверши її, або wf skip/block з причиною.`,
    );
}

/** Development work still open (to do or in progress): while it exists no downstream proof may be re-closed. */
export function openDevelopment(state) {
  return state.items.filter(
    (i) =>
      (i.status === 'todo' || i.status === 'doing') &&
      !i.optional &&
      !isLockedNow(state.items, i) &&
      // a design not yet started never holds back the tests and gates of finished work (owner 29.11)
      !(['Design', 'Design QA'].includes(stageBaseOf(guessStage(i))) && i.status === 'todo') &&
      !DOWNSTREAM_BASES.has(stageBaseOf(guessStage(i))),
  );
}

export function progress(state) {
  // a locked (bud) item that is still waiting is not part of the progress until it unlocks (owner 29.11)
  const items = state.items.filter((i) => !isHidden(i) && !isLockedNow(state.items, i));
  const total = items.length;
  // a skipped step is not needed for this task: it counts as finished
  // outdated downstream proofs (tests, CI, deploy done before newer work) must be re-run: not progress (owner 29.11)
  const stale = new Set(staleItems(state).map((i) => i.id));
  const done = items.filter(
    (i) =>
      (i.status === 'done' && !stale.has(i.id) && i.reverify !== true) ||
      (i.status === 'skipped' && i.na),
  ).length;
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  return { done, total, pct, left: total === 0 ? 0 : 100 - pct };
}

/** What the journal stores: type, ts, ids and categories only. */
export function toJournalEntry(event) {
  const { type, ts, item, kind, needs, task, ref, question } = event;
  return Object.fromEntries(
    Object.entries({ type, ts, item, kind, needs, task, ref, question }).filter(
      ([, v]) => v !== undefined,
    ),
  );
}

/**
 * Queue order (owner 01.12, R.225): the order never changes. Inside a stage the steps run strictly in the order they
 * were added, which is also the order of the squares in the widget grid; no kind (ac, step, extra) jumps ahead.
 */
export function orderTodo(items) {
  return [...items];
}

/** Hard rule (owner, 29.11): every task has a scheduled Watchdog task registered in wf; the chat never watches by itself. */
export const WATCHDOG_MISSING =
  '! НЕМАЄ запланованого Watchdog: створи scheduled task «Watchdog» (create_trigger) і зареєструй: wf watchdog <trigger_id>. Без нього хід не завершується.';

export function renderStatus(state) {
  if (!state.task) return 'wf: немає активної задачі (wf start <id>)';
  const { done, total, pct, left } = progress(state);
  const doing = state.items.filter((i) => i.status === 'doing');
  const blocked = state.items.filter((i) => i.status === 'blocked');
  const withEvidence = state.items.filter((i) => i.status === 'done' && i.evidence).length;
  const line = (label, list) => `${label}${list.map((i) => i.id).join(', ') || '—'}`;
  const out = [
    `${state.task.id} · ${done}/${total} (${pct}%) · лишилось ${left}%`,
    line('в роботі:    ', doing),
    ...doing
      .filter((i) => typeof i.pct !== 'number')
      .map(
        (i) =>
          `! ${i.id}: прогрес кроку не звітовано, смужка в віджеті порожня: wf note ${i.id} "<що робиться>" --pct <0-100>`,
      ),
    ...unattendedItems(state).map(
      (u) =>
        `! ${u.id}: UNATTENDED ${u.minutes} min: wf started it, the chat has not begun; start the real work now and report it (wf note ${u.id} "<what you do>" --pct N)`,
    ),
    ...state.items
      .filter((i) => i.status === 'done' && i.reverify === true)
      .map(
        (i) =>
          `! ${i.id}: re-verifying ${Math.max(0, Math.round((Date.now() - (i.reverifyAt ?? Date.now())) / 60000))} min: this is next, prove it now (wf done ${i.id} --evidence …)`,
      ),
    `наступне:    ${nextItem(state)?.id ?? '—'}`,
    ...(state.items.some((i) => i.from === 'owner' && i.status === 'todo')
      ? [
          `черга власника: ${state.items
            .filter((i) => i.from === 'owner' && i.status === 'todo')
            .map((i) => i.id)
            .join(' ')}`,
        ]
      : []),
    blocked.length
      ? `чекає на мене (${blocked.length}): ${blocked.map((i) => `${i.id}[${i.needs}]`).join(' · ')}`
      : 'чекає на мене: —',
    `доказів: ${withEvidence}/${done} · без прогресу: ${state.stall ?? 0}`,
  ];
  const openQ = (state.questions ?? []).filter((q) => q.status === 'open');
  if (openQ.length)
    out.push(`відкриті питання (${openQ.length}): ${openQ.map((q) => q.id).join(' ')}`);
  if (!state.task.summary) {
    out.push(
      '! немає короткого опису для віджета: wf summary <текст> (≤120 символів, англійською)',
    );
  }
  // the In progress card shows a live note: an item in progress without a fresh one (8 min) is a reporting defect
  for (const i of state.items.filter((x) => x.status === 'doing')) {
    if (!i.note || Date.now() - (i.noteAt ?? 0) > 8 * 60000)
      out.push(
        `! ${i.id}: картка In progress без свіжого опису, зараз же: wf note ${i.id} "<що саме робиться>"`,
      );
  }
  if (!state.watchdog) out.push(WATCHDOG_MISSING);
  const nx = nextItem(state);
  const pendingAp = approvalPending(state);
  if (pendingAp.length) {
    // owner 30.11: a pending approval stops ALL work; the banner goes right under the header so it cannot be missed
    out.splice(
      1,
      0,
      `⛔ ВСЮ РОБОТУ ЗУПИНЕНО: чекає схвалення власника: ${pendingAp.map((i) => i.id).join(', ')}. Покажи це власнику ЗАРАЗ (назва + борди) і завершуй хід; нічого іншого не починай, поки не буде wf approve <id> --owner "<його слова>"`,
    );
  } else if (nx) {
    out.push(
      `ДІЯ: роби ${nx.id} (${stageNameOf(nx)}) зараз і далі по порядку, поки категорія не закрита; пауза лише між категоріями; не питай дозволу (wf done --evidence)${nx.status === 'done' ? ' · це повторний прогін: тести застаріли після нових пунктів' : ''}`,
    );
  }
  if ((state.stall ?? 0) >= STALL_AFTER) {
    out.push('! довго без прогресу — змінити підхід (spike/рефлексія), не зупинятись');
  }
  return out.join('\n');
}

/** Markdown for the pinned "Прогрес" Linear comment (SPO-643); the poster is whoever has Linear access. */
export function renderReport(state, nowLabel = '') {
  if (!state.task) return '';
  const { done, total, pct, left } = progress(state);
  const mark = { done: 'x', todo: ' ', doing: ' ', blocked: ' ' };
  const lines = [
    `**Прогрес${nowLabel ? ` ${nowLabel}` : ''} · ${done}/${total} (${pct}%) · лишилось ${left}%**`,
    '',
  ];
  for (const i of state.items) {
    const tag =
      i.status === 'doing'
        ? ' — _в роботі_'
        : i.status === 'blocked'
          ? ` — _чекає на мене: ${i.needs}_`
          : '';
    lines.push(`- [${mark[i.status]}] ${i.id}${i.text ? ` ${i.text}` : ''}${tag}`);
  }
  const waiting = state.items.filter((i) => i.status === 'blocked');
  if (waiting.length > 0) {
    lines.push(
      '',
      `**Чекає на мене (${waiting.length}):** ${waiting.map((i) => `${i.id} [${i.needs}]${i.reason ? ` ${i.reason}` : ''}`).join(' · ')}`,
    );
  }
  return lines.join('\n');
}

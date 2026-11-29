/**
 * SPO-639 (W17 B3): collector for the Dev Console. Unit = task: union of the active wf task, `ready-for-cpd/SPO-N`
 * branches and unmerged `SPO-N*` branches. Read-only; git and the file system are injected so it is testable.
 * Output strings are short identifiers/counters only (no free text, no PII) and pass `validateSnapshot`.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The only host-project knowledge (task pattern, repo, dirs) comes from devflow.config.json. */
const CONFIG = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'devflow.config.json'),
    'utf8',
  ),
);
const REPO = CONFIG.repo;
const TASK_CORE = CONFIG.taskPattern.replace(/^\^|\$$/g, '');

export const SNAPSHOT_V = 1;
/** @param {string} id */
export const isTaskId = (id) => new RegExp(CONFIG.taskPattern).test(String(id));
const TASK_RE = new RegExp(CONFIG.taskPattern);
const STATUSES = ['todo', 'doing', 'done', 'blocked', 'skipped'];
const PROTECTED = /^(main|master|HEAD|origin|develop|release\/.*)$/;

/** `ready-for-cpd/SPO-639` | `SPO-639-foo` | `feature/SPO-639` -> `SPO-639`, else null. */
/** @param {string} name */
export function taskOfBranch(name) {
  // case-insensitive: local work branches are often lower-case (`spo-608-localhost`)
  const m = new RegExp(`(?:^|/)(${TASK_CORE})(?:[-_/].*)?$`, 'i').exec(String(name));
  return m ? m[1].toUpperCase() : null;
}

/** Deploy marker after prod: only `ready-for-cpd/*` branches whose tip is contained in a deployed SHA of the same task. */
/**
 * @param {{ branches: { name: string, sha: string }[], deployed: { task: string, sha: string }[], isAncestor: (a: string, b: string) => boolean }} o
 */
export function selectBranchesToDelete({ branches, deployed, isAncestor }) {
  const out = [];
  for (const b of branches) {
    if (!b || typeof b.name !== 'string' || PROTECTED.test(b.name)) continue;
    if (!b.name.startsWith('ready-for-cpd/')) continue;
    const task = taskOfBranch(b.name);
    if (!task) continue;
    const dep = deployed.find((d) => d.task === task);
    if (!dep) continue;
    let contained;
    try {
      contained = isAncestor(b.sha, dep.sha) === true;
    } catch {
      contained = false;
    }
    if (contained) out.push(b.name);
  }
  return out.sort();
}

/** @param {string} root @param {string} task @returns {any[]} */
function shardsOf(root, task) {
  const dir = join(root, 'docs/reviews/dash', task);
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith('.json')) continue;
    try {
      out.push(JSON.parse(readFileSync(join(dir, f), 'utf8')));
    } catch {
      /* a broken shard is skipped; health shows it */
    }
  }
  return out;
}

/** @param {any[]} shards */
function mergeShards(shards) {
  const sum = {
    sessions: shards.length,
    prompts: 0,
    stops: 0,
    unforced: 0,
    nudges: 0,
    tools: 0,
    compactions: 0,
    lastTs: null,
    byTool: /** @type {Record<string, number>} */ ({}),
    byHour: /** @type {Record<string, number>} */ ({}),
  };
  for (const s of shards) {
    sum.prompts += s.turns?.prompts ?? 0;
    sum.stops += s.turns?.stops ?? 0;
    sum.unforced += s.turns?.unforced ?? 0;
    sum.nudges += s.turns?.nudges ?? 0;
    for (const [name, n] of Object.entries(s.counts?.tools ?? {}))
      if (typeof n === 'number') sum.byTool[name] = (sum.byTool[name] ?? 0) + n;
    for (const [hour, n] of Object.entries(s.counts?.byHour ?? {}))
      if (typeof n === 'number') sum.byHour[hour] = (sum.byHour[hour] ?? 0) + n;
    sum.tools += Object.values(s.counts?.tools ?? {}).reduce(
      (a, b) => a + (typeof b === 'number' ? b : 0),
      0,
    );
    sum.compactions += Array.isArray(s.compactions) ? s.compactions.length : 0;
    if (typeof s.lastTs === 'number' && (sum.lastTs === null || s.lastTs > sum.lastTs))
      sum.lastTs = s.lastTs;
  }
  return sum;
}

/**
 * Tasks marked Deployed to prod (`scripts/dash-close.mjs SPO-N`, run by the cpd step after the branch is deleted).
 * @param {string} root @param {string} [stateDir] @returns {Set<string>}
 */
export function readClosed(root, stateDir) {
  try {
    const o = JSON.parse(
      readFileSync(join(stateDir ?? join(root, '.claude/state'), 'deployed-prod.json'), 'utf8'),
    );
    return new Set(
      Array.isArray(o.tasks)
        ? o.tasks.filter((/** @type {any} */ x) => typeof x === 'string' && TASK_RE.test(x))
        : [],
    );
  } catch {
    return new Set();
  }
}

/** A tab closes only when the task is Deployed to prod AND no ready-for-cpd branch is left (spec B7). */
/** @param {{ id: string, closed: Set<string>, hasReadyBranch: boolean }} o */
export function isClosed({ id, closed, hasReadyBranch }) {
  return closed.has(id) && !hasReadyBranch;
}

/** @param {string} s */
const kindOfDoc = (s) =>
  /spike/i.test(s)
    ? 'spike'
    : /risk/i.test(s)
      ? 'risk'
      : /plan/i.test(s)
        ? 'plan'
        : /design|canvas/i.test(s)
          ? 'design'
          : /closeout/i.test(s)
            ? 'closeout'
            : /spec|W\d+/i.test(s)
              ? 'spec'
              : 'doc';

/** Documents of a task under docs/specs and docs/plans (names only, no content). @param {string} root @param {string} id */
export function docsOf(root, id) {
  const out = [];
  for (const dir of ['docs/specs', 'docs/plans']) {
    let files;
    try {
      files = readdirSync(join(root, dir));
    } catch {
      continue;
    }
    for (const f of files.sort()) {
      if (!f.endsWith('.md') || !f.startsWith(`${id}-`)) continue;
      out.push({
        name: f.replace(/\.md$/, '').slice(0, 70),
        kind: kindOfDoc(f),
        dir: dir.slice(5),
      });
    }
  }
  return out;
}

/**
 * Text of one listed document (Dev Console doc viewer). Only a file that `docsOf` lists for this task can be read, so no
 * path from the request ever reaches the file system. Null for anything else; capped so a huge file cannot flood the UI.
 * @param {string} root @param {string} id @param {string} dir @param {string} name @returns {string | null}
 */
export function readDoc(root, id, dir, name) {
  if (!TASK_RE.test(id) || (dir !== 'specs' && dir !== 'plans')) return null;
  if (!docsOf(root, id).some((d) => d.dir === dir && d.name === name)) return null;
  try {
    return readFileSync(join(root, 'docs', dir, `${name}.md`), 'utf8').slice(0, 400000);
  } catch {
    return null;
  }
}

const ARTIFACT_RE = /https:\/\/claude\.ai\/(?:code\/)?artifact\/([0-9a-f-]{36})/gi;
/**
 * Design canvases of a task: claude.ai artifact links written in its spec and plan documents (ids only; the UI builds
 * the link). The documents are where the owner-approved canvases are recorded, so no second list is kept.
 * @param {string} root @param {string} id @returns {{ id: string, doc: string }[]}
 */
export function designsOf(root, id) {
  /** @type {{ id: string, doc: string }[]} */
  const out = [];
  const seen = new Set();
  for (const d of docsOf(root, id)) {
    let text;
    try {
      text = readFileSync(join(root, 'docs', d.dir, `${d.name}.md`), 'utf8');
    } catch {
      continue;
    }
    for (const m of text.matchAll(ARTIFACT_RE)) {
      const aid = m[1].toLowerCase();
      if (seen.has(aid)) continue;
      seen.add(aid);
      out.push({ id: aid, doc: d.name });
    }
  }
  return out.slice(0, 20);
}

/** Risk register counts from `| R<n> |` rows of the task's risk docs: impact H/M/L as marked in the table. @param {string} root @param {string} id */
export function risksOf(root, id) {
  const sum = { total: 0, high: 0, medium: 0, low: 0 };
  let files;
  try {
    files = readdirSync(join(root, 'docs/plans')).filter(
      (f) => f.startsWith(`${id}-`) && /risk/i.test(f),
    );
  } catch {
    return sum;
  }
  const seen = new Set();
  for (const f of files) {
    for (const line of readFileSync(join(root, 'docs/plans', f), 'utf8').split('\n')) {
      const m = /^\|\s*(R\d+)\s*\|(.*)$/.exec(line);
      if (!m || seen.has(m[1])) continue;
      seen.add(m[1]);
      sum.total += 1;
      const cells = m[2].split('|').map((c) => c.replace(/\*/g, '').trim());
      const impact = cells[2];
      if (impact === 'H') sum.high += 1;
      else if (impact === 'M') sum.medium += 1;
      else sum.low += 1;
    }
  }
  return sum;
}

/**
 * First-run overview for the Setup tab. Read-only on purpose: it reports what is configured and which command
 * changes it. Never returns the Linear key, only whether one is present.
 */
export function setupOf(env = process.env, exists = existsSync, home = env.HOME ?? '') {
  return {
    project: String(CONFIG.brand ?? ''),
    repo: String(CONFIG.repo ?? ''),
    stateBranch: String(CONFIG.publish?.branch ?? ''),
    dashboardUrl: String(CONFIG.dashboardUrl ?? ''),
    linearKey: Boolean(env.LINEAR_API_KEY),
    widget: exists(join(home, 'Applications', 'Progress Widget.app')),
    workflows: ['ci.yml', 'deploy-hosting.yml'],
  };
}

/**
 * Self-diagnosis shown on the Setup tab: each check says what is wrong and the one command that fixes it.
 * @param {string} root @param {(...a: string[]) => string} git @param {(p: string) => boolean} [exists]
 */
export function checksOf(root, git, exists = existsSync) {
  const branch = String(CONFIG.publish?.branch ?? 'wf-state');
  const refOk = () => {
    try {
      git('rev-parse', '--verify', '-q', `origin/${branch}`);
      return true;
    } catch {
      return false;
    }
  };
  const hooked = () => {
    try {
      return readFileSync(join(root, dirname(CONFIG.stateDir), 'settings.json'), 'utf8').includes(
        'wf-context-hook',
      );
    } catch {
      return false;
    }
  };
  return [
    {
      label: 'wf state present',
      ok: [CONFIG.stateDir, CONFIG.mirrorDir].some((d) => exists(join(root, d, 'wf.json'))),
      fix: 'node devflow/bin/devflow.mjs init',
    },
    { label: 'prompt hook wired', ok: hooked(), fix: 'node devflow/bin/devflow.mjs init' },
    { label: `${branch} fetched`, ok: refOk(), fix: `git fetch origin ${branch}` },
    {
      label: 'devflow config readable',
      ok: Boolean(CONFIG.repo && CONFIG.taskPattern),
      fix: 'edit devflow/devflow.config.json',
    },
  ];
}

/** Rule files in .claude/rules (names only). @param {string} root */
export function rulesOf(root) {
  try {
    return readdirSync(join(root, '.claude/rules'))
      .filter((f) => f.endsWith('.md'))
      .map((f) => f.replace(/\.md$/, ''))
      .sort();
  } catch {
    return [];
  }
}

/** @param {string} root @param {string} [stateDir] @returns {any} */
function readWf(root, stateDir) {
  // The cloud session mirrors its wf.json to the mirror dir of the config (the remote tools cannot write under .claude), so
  // this machine shows the plan live; a real local state wins when both exist.
  for (const dir of [stateDir ?? join(root, '.claude/state'), join(root, CONFIG.mirrorDir)]) {
    try {
      const file = join(dir, 'wf.json');
      return { ...JSON.parse(readFileSync(file, 'utf8')), mtimeMs: statSync(file).mtimeMs };
    } catch {
      /* try the next source */
    }
  }
  return null;
}

/**
 * Tasks that other sessions (cloud chats) published to the state branch, so the console shows their plans, not zeros.
 * `git` is the injected runner; no branch or no data = empty list.
 * @param {(...a: string[]) => string} git
 * @returns {Map<string, { items: any[], branch: string | null, at?: number, title?: string, summary?: string, questions?: any[] }>}
 */
export function publishedTasks(git) {
  const out = new Map();
  const ref = `origin/${CONFIG.publish?.branch ?? 'wf-state'}`;
  const dir = CONFIG.publish?.dir ?? 'wf';
  /** @type {string[]} */
  let files;
  try {
    files = git('ls-tree', '--name-only', ref, `${dir}/`).split('\n').filter(Boolean);
  } catch {
    return out;
  }
  for (const f of files) {
    try {
      const snap = JSON.parse(git('show', `${ref}:${f}`));
      for (const t of snap.tasks ?? []) {
        if (!TASK_RE.test(String(t.task))) continue;
        const items = (t.blocks ?? []).map((/** @type {any} */ b) => ({
          id: b.id,
          status: STATUSES.includes(b.status) ? b.status : 'todo',
          text: b.text,
          stale: b.stale === true,
          ...(b.from === 'owner' ? { from: 'owner' } : {}),
          stage: String(b.stage ?? '').slice(0, 40),
          why: String(b.why ?? '').slice(0, 80),
          ...(b.rechecking ? { rechecking: true } : {}),
          ...(b.note ? { note: String(b.note).slice(0, 80) } : {}),
          ...(b.na ? { na: true } : {}),
          ...(b.lockedNow ? { lockedNow: true } : {}),
          ...(b.canvas ? { canvas: String(b.canvas).slice(0, 300) } : {}),
        }));
        const prev = out.get(t.task);
        if (!prev || items.length >= prev.items.length)
          out.set(t.task, {
            items,
            branch: t.branch ?? null,
            title: String(t.title ?? ''),
            summary: String(t.summary ?? '').slice(0, 120),
            questions: Array.isArray(t.questions) ? t.questions : [],
            at: Number(snap.updatedAt ?? 0),
          });
      }
    } catch {
      /* unreadable source: skip it */
    }
  }
  return out;
}

/**
 * What the native widget shows besides tasks (branches, prompts to copy, pipeline): taken from the newest published source.
 * @param {(...a: string[]) => string} git
 */
export function widgetFeed(git) {
  const empty = {
    branches: [],
    prompts: [],
    pipeline: [],
    insights: null,
    watchdog: null,
    weak: [],
    next: {},
  };
  const ref = `origin/${CONFIG.publish?.branch ?? 'wf-state'}`;
  const dir = CONFIG.publish?.dir ?? 'wf';
  try {
    let best = null;
    /** @type {Record<string, any>} */
    const next = {};
    /** @type {{ at: number, tasks: any[] }[]} */
    const all = [];
    for (const f of git('ls-tree', '--name-only', ref, `${dir}/`).split('\n').filter(Boolean)) {
      try {
        const s = JSON.parse(git('show', `${ref}:${f}`));
        if (!best || Number(s.updatedAt ?? 0) > Number(best.updatedAt ?? 0)) best = s;
        all.push({ at: Number(s.updatedAt ?? 0), tasks: s.tasks ?? [] });
      } catch {
        /* unreadable source */
      }
    }
    if (!best) return empty;
    for (const src of all.sort((a, b) => a.at - b.at))
      for (const t of src.tasks)
        if (t.next && typeof t.next === 'object')
          next[String(t.task)] = {
            ...t.next,
            ...(Array.isArray(t.doingCards) && t.doingCards.length ? { doing: t.doingCards } : {}),
          };
    const arr = (/** @type {any} */ a) => (Array.isArray(a) ? a.slice(0, 60) : []);
    return {
      branches: arr(best.branches),
      prompts: arr(best.prompts),
      pipeline: arr(best.pipeline),
      insights: best.insights && typeof best.insights === 'object' ? best.insights : null,
      watchdog: best.watchdog && typeof best.watchdog === 'object' ? best.watchdog : null,
      weak: arr(best.weak),
      next,
    };
  } catch {
    return empty;
  }
}

/**
 * Latest CI runs of main via an injected `gh api` runner (optional: no gh or no network = empty list, never an error).
 * @param {(path: string) => string} gh
 */
export function ciRuns(gh) {
  try {
    const o = JSON.parse(gh(`repos/${REPO}/actions/runs?branch=main&per_page=8`));
    return (Array.isArray(o.workflow_runs) ? o.workflow_runs : [])
      .slice(0, 8)
      .map((/** @type {any} */ r) => {
        const ms = Date.parse(r.updated_at) - Date.parse(r.run_started_at);
        return {
          name: String(r.name ?? '').slice(0, 40),
          status: String(r.conclusion ?? r.status ?? 'unknown').slice(0, 20),
          sha: String(r.head_sha ?? '').slice(0, 7),
          sec: Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1000)) : null,
        };
      });
  } catch {
    return [];
  }
}

/**
 * Jobs of the newest CI run on main (quality gates as CI sees them). Fail-soft like ciRuns.
 * @param {(path: string) => string} gh
 */
export function ciJobs(gh) {
  try {
    const runs =
      JSON.parse(gh(`repos/${REPO}/actions/runs?branch=main&per_page=8`)).workflow_runs ?? [];
    const run = runs.find((/** @type {any} */ r) => r.name === 'CI');
    if (!run) return [];
    const jobs =
      JSON.parse(gh(`repos/${REPO}/actions/runs/${Number(run.id)}/jobs?per_page=30`)).jobs ?? [];
    return jobs.slice(0, 30).map((/** @type {any} */ j) => {
      const ms = Date.parse(j.completed_at) - Date.parse(j.started_at);
      return {
        name: String(j.name ?? '').slice(0, 40),
        status: String(j.conclusion ?? j.status ?? 'unknown').slice(0, 20),
        sec: Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1000)) : null,
      };
    });
  } catch {
    return [];
  }
}

/**
 * @param {{ root: string, stateDir?: string, git: (...args: string[]) => string, gh?: (path: string) => string, linear?: Record<string, { state: string, syncedSecAgo: number | null, summary?: string }>, now?: number }} o
 */
export function collect({ root, stateDir, git, gh, linear = {}, now = Date.now() }) {
  /** @param {...string} a */
  const safeGit = (...a) => {
    try {
      return git(...a);
    } catch {
      return '';
    }
  };
  const ready = new Map();
  for (const line of safeGit('branch', '-a', '--format=%(refname:short) %(objectname)').split(
    '\n',
  )) {
    const [name, sha] = line.trim().split(' ');
    if (!name) continue;
    const clean = name.replace(/^origin\//, '');
    if (clean.startsWith('ready-for-cpd/')) ready.set(clean, sha ?? '');
  }
  const unmerged = new Set(
    safeGit('branch', '--no-merged', 'origin/main', '--format=%(refname:short)')
      .split('\n')
      .map((n) => taskOfBranch(n.trim()))
      .filter(Boolean),
  );
  const wf = readWf(root, stateDir);
  const published = publishedTasks(safeGit);
  const ids = new Set();
  for (const id of published.keys()) ids.add(id);
  if (wf?.task?.id && TASK_RE.test(wf.task.id)) ids.add(wf.task.id);
  for (const name of ready.keys()) {
    const t = taskOfBranch(name);
    if (t) ids.add(t);
  }
  for (const t of unmerged) ids.add(t);

  const closed = readClosed(root, stateDir);
  const hasReady = (/** @type {string} */ id) =>
    [...ready.keys()].some((n) => taskOfBranch(n) === id);
  const tasks = [...ids]
    .filter((id) => !isClosed({ id, closed, hasReadyBranch: hasReady(id) }))
    .sort()
    .map((id) => {
      const isWf = wf?.task?.id === id;
      const pub = published.get(id);
      // A stale local/mirror copy must not hide newer progress: the newer of the two wins (no restart needed).
      const pubNewer = !!pub && (pub.at ?? 0) > (wf?.mtimeMs ?? 0);
      let items =
        isWf && Array.isArray(wf.items) && !pubNewer ? wf.items : (pub?.items ?? wf?.items ?? []);
      if (isWf && !pubNewer) {
        // Same verdict as the widget (it is published in the snapshot): outdated tests/CI/deploy are not progress.
        const meta = new Map((pub?.items ?? []).map((/** @type {any} */ i) => [i.id, i]));
        items = items.map((/** @type {any} */ i) => ({
          ...i,
          stale: meta.get(i.id)?.stale === true,
          rechecking: meta.get(i.id)?.rechecking === true,
          stage: i.stage || meta.get(i.id)?.stage || '',
        }));
      }
      const counts = Object.fromEntries(
        STATUSES.map((s) => [s, items.filter((/** @type {any} */ i) => i.status === s).length]),
      );
      const rerun = items.filter((/** @type {any} */ i) => i.status === 'done' && i.stale).length;
      // Same formula as `wf status` and the widget: a waiting locked (bud) item and a hidden optional step are not part
      // of the progress, a skipped-n/a step counts as finished (owner 29.11: one number everywhere).
      const othersOpen = items.some(
        (/** @type {any} */ i) =>
          !i.locked &&
          ['todo', 'doing', 'blocked'].includes(i.status) &&
          !(i.optional && i.status === 'todo'),
      );
      const outOfCount = (/** @type {any} */ i) =>
        i.lockedNow === true ||
        (i.locked === true && othersOpen) ||
        (i.optional === true && i.status === 'todo');
      const counted = items.filter((/** @type {any} */ i) => !outOfCount(i));
      const naDone = counted.filter(
        (/** @type {any} */ i) => i.status === 'skipped' && i.na,
      ).length;
      const done = counts.done - rerun + naDone;
      const branch = [...ready.keys()].find((n) => taskOfBranch(n) === id) ?? pub?.branch ?? null;
      const title = String((isWf ? wf?.task?.title : '') || pub?.title || '').slice(0, 80);
      return {
        id,
        title,
        summary: String(
          (isWf ? wf?.task?.summary : '') || pub?.summary || linear[id]?.summary || '',
        ).slice(0, 120),
        source: isWf || pub ? 'wf' : branch ? 'ready' : 'branch',
        plan: {
          total: counted.length,
          ...counts,
          done,
          rerun,
          pct: counted.length ? Math.round((done / counted.length) * 100) : 0,
        },
        items: items.map((/** @type {any} */ i) => ({
          id: String(i.id).slice(0, 20),
          status: i.status,
          kind: i.kind,
          stale: i.stale === true,
          ...(i.rechecking ? { rechecking: true } : {}),
          ...(i.na ? { na: true } : {}),
          ...(i.lockedNow ? { lockedNow: true } : {}),
          ...(i.canvas ? { canvas: String(i.canvas).slice(0, 300) } : {}),
          ...(i.lane || i.stage === 'Development · Later'
            ? { lane: String(i.lane ?? 'Development').slice(0, 40) }
            : {}),
          ...(i.amends ? { amends: String(i.amends).slice(0, 20) } : {}),
          ...(i.note ? { note: String(i.note).slice(0, 80) } : {}),
          stage: i.stage === 'Development · Later' ? 'Later' : String(i.stage ?? '').slice(0, 40),
          ...(i.from === 'owner' ? { from: 'owner' } : {}),
          text: String(i.text ?? '').slice(0, 70),
          why: String(
            i.why ??
              (i.status === 'blocked'
                ? `${i.needs ?? '?'}${i.reason ? ` · ${i.reason}` : ''}`
                : (i.reason ?? '')),
          ).slice(0, 80),
        })),
        questions: questionsOf(isWf && !pubNewer ? wf?.questions : pub?.questions),
        linear: linear[id] ?? null,
        docs: docsOf(root, id),
        designs: designsOf(root, id),
        risks: risksOf(root, id),
        blocked: items
          .filter((/** @type {any} */ i) => i.status === 'blocked')
          .map((/** @type {any} */ i) => ({ id: i.id, needs: i.needs })),
        branch,
        capture: mergeShards(shardsOf(root, id)),
      };
    });
  return {
    v: SNAPSHOT_V,
    generatedAt: now,
    repo: REPO ?? '',
    tasks,
    readyBranches: [...ready.keys()].sort(),
    ci: gh ? ciRuns(gh) : [],
    jobs: gh ? ciJobs(gh) : [],
    release: {
      unpushed: Number(safeGit('rev-list', '--count', 'origin/main..HEAD')) || 0,
      deployed: [...closed].sort(),
    },
    rules: rulesOf(root),
    setup: { ...setupOf(), checks: checksOf(root, git) },
  };
}

/** Open questions for the owner: prose up to 400 chars, quick answers up to 60; everything else stays short. */
/** @param {any} list */
function questionsOf(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(-12).map((/** @type {any} */ q) => ({
    id: String(q.id ?? '').slice(0, 20),
    text: String(q.text ?? '').slice(0, 400),
    status: ['answered', 'dismissed'].includes(q.status) ? q.status : 'open',
    ...(Array.isArray(q.options) && q.options.length
      ? { options: q.options.slice(0, 4).map((/** @type {any} */ o) => String(o).slice(0, 60)) }
      : {}),
    ...(q.item ? { item: String(q.item).slice(0, 40) } : {}),
    ...(q.answer ? { answer: String(q.answer).slice(0, 400) } : {}),
    askedAt: Number(q.askedAt ?? 0),
  }));
}

const SECRET_LIKE =
  /(\bghp_|\bgithub_pat_|\bsk-[A-Za-z0-9]{8,}|\blin_api_|\bAIza|\bxox[abp]-|[A-Za-z0-9+/_]{32,})/;
const EMAIL_LIKE = /\S+@\S+\.\S+/;

/** Returns a list of problems; empty = safe to serve/commit. Every string must be short and free of token/email shapes. */
/** @param {any} snapshot @returns {string[]} */
export function validateSnapshot(snapshot) {
  /** @type {string[]} */
  const problems = [];
  /** @param {any} v @param {string} path @returns {void} */
  const walk = (v, path) => {
    if (typeof v === 'string') {
      // `summary` is the one-line widget description (≤120, see cleanSummary); every other string stays ≤80.
      const max = path.endsWith('.summary')
        ? 120
        : /\.items\[\d+\]\.canvas$/.test(path)
          ? 300
          : /\.questions\[\d+\]\.(text|answer)$/.test(path)
            ? 400
            : 80;
      if (v.length > max) problems.push(`${path}: longer than ${max} chars`);
      if (EMAIL_LIKE.test(v)) problems.push(`${path}: looks like an email`);
      // a claude.ai artifact id in a design canvas link is a public page id, not a secret
      const probe = /\.items\[\d+\]\.canvas$/.test(path)
        ? v.replace(/https:\/\/claude\.ai\/artifact\/[A-Za-z0-9]+/g, 'https://claude.ai/artifact/')
        : v;
      if (SECRET_LIKE.test(probe)) problems.push(`${path}: looks like a token`);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === 'object')
      for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
  };
  walk(snapshot, '$');
  if (snapshot?.v !== SNAPSHOT_V) problems.push('$.v: unknown schema version');
  for (const t of snapshot?.tasks ?? [])
    if (!TASK_RE.test(t.id)) problems.push(`task id invalid: ${String(t.id).slice(0, 20)}`);
  return problems;
}

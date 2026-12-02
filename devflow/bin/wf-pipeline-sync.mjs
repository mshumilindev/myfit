#!/usr/bin/env node
/**
 * owner 02.12 (R.252): CI, deploys and mutation testing move through wf by script, never by the chat remembering.
 * For the pushed HEAD, each pipeline step follows its GitHub run: queued/running -> doing (+ note), success -> done with the
 * run id as evidence, failure -> blocked with the run id. Run by the watchdog daemon every cycle; `plan` is pure and tested.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CPD_TTL_MS, cpdAt } from '../core/wf-cpd.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/** wf item id -> which GitHub workflow proves it. `job` narrows deploy runs to the target. */
export const PIPELINE_STEPS = [
  { id: 'ci.1', workflow: 'ci.yml', label: 'CI', events: ['push'] },
  { id: 'deploy-test.1', workflow: 'deploy-hosting.yml', label: 'Deploy test', job: 'test' },
  { id: 'deploy-prod.1', workflow: 'deploy-hosting.yml', label: 'Deploy prod', job: 'prod' },
  {
    id: 'gate.20',
    workflow: 'mutation.yml',
    label: 'Stryker',
    events: ['workflow_dispatch', 'push'],
  },
];

/** CI-only quality gates -> the CI jobs (name regexes) that prove them; all matching jobs must be green. */
export const GATE_JOBS = {
  'gate.5': /^Client tests \d\/8$/,
  'gate.7': /^Patch coverage$/,
  'gate.13': /^Firestore rules/,
  'gate.14': /^Build \(client\)$/,
  'gate.15': /^Build Storybook$/,
  'gate.16': /^Copy-paste detector/,
  'gate.17': /^(Security \(Semgrep\)|Secret scan|Types · boundaries · audit)/,
  'gate.18': /^(Layout audit|Layout shard)/,
  'gate.19': /^(Calls e2e|Passkeys e2e)/,
};

/**
 * Inside the owner's `cpd` window the pipeline walks itself: green CI of HEAD -> deploy test; green test deploy -> deploy prod
 * (never earlier, never without a green CI of the same commit). Returns the deploy targets to dispatch now.
 * @param {Record<string, any[]>} runsByStep @param {boolean} cpdOpen
 */
export function dispatchPlan(runsByStep, cpdOpen, cpdAtMs = 0) {
  if (!cpdOpen) return [];
  const ci = (runsByStep['ci.1'] ?? [])[0];
  const test = (runsByStep['deploy-test.1'] ?? [])[0];
  const prod = (runsByStep['deploy-prod.1'] ?? [])[0];
  if (!ci || ci.status !== 'completed' || ci.conclusion !== 'success') return [];
  // the cpd word must come BEFORE the push it covers: a commit pushed earlier is never deployed by a later word
  if (cpdAtMs && Date.parse(ci.created_at ?? '') < cpdAtMs) return [];
  if (!test) return ['test'];
  if (test.status === 'completed' && test.conclusion === 'success' && !prod) return ['prod'];
  return [];
}

/**
 * Mutation testing (Stryker, gate.20) is proven by its own workflow for the pushed head: dispatched once, after a green CI,
 * inside the owner's cpd window, when no run for this head exists yet (02.12: it stayed "say cpd" because nobody dispatched it).
 */
export function mutationDispatch(runsByStep, cpdOpen, cpdAtMs = 0) {
  if (!cpdOpen) return false;
  const ci = (runsByStep['ci.1'] ?? [])[0];
  if (!ci || ci.status !== 'completed' || ci.conclusion !== 'success') return false;
  if (cpdAtMs && Date.parse(ci.created_at ?? '') < cpdAtMs) return false;
  return (runsByStep['gate.20'] ?? []).length === 0;
}

/**
 * Gate steps follow the jobs of the CI run of the pushed HEAD: every matching job green and the step not yet proven by this
 * run -> reopen (its old proof belongs to an older commit) and done with the run id.
 * @param {any[]} items @param {{id:number}|undefined} ciRun @param {{name:string, conclusion:string|null}[]} jobs
 */
export function gatePlan(items, ciRun, jobs) {
  const out = [];
  if (!ciRun) return out;
  for (const [id, re] of Object.entries(GATE_JOBS)) {
    const item = items.find((i) => i.id === id);
    const mine = jobs.filter((j) => re.test(j.name));
    if (!item || mine.length === 0 || mine.some((j) => j.conclusion !== 'success')) continue;
    if (item.status === 'done' && String(item.evidence ?? '').includes(String(ciRun.id))) continue;
    out.push({
      id,
      op: 'reopen',
      text: `new push ${String(ciRun.head_sha).slice(0, 7)}: proof of the old commit no longer applies`,
    });
    out.push({
      id,
      op: 'done',
      text: `CI run ${ciRun.id} on ${String(ciRun.head_sha).slice(0, 7)}: ${mine.length} job(s) success (${mine[0].name}${mine.length > 1 ? ', ...' : ''})`,
    });
  }
  return out;
}

/**
 * @param {any[]} items wf items  @param {Record<string, any[]>} runsByStep newest first, runs of the pushed HEAD only
 * @returns {{id:string, op:'doing'|'note'|'done'|'block', text:string, pct?:number}[]}
 */
export function plan(rawItems, runsByStep) {
  const items = rawItems.map((i) => ({ ...i })); // never mutate the caller's state
  const out = [];
  const byId = new Map(items.map((i) => [i.id, i]));
  let anyDoing = items.some((i) => i.status === 'doing');
  /** the step becomes the one doing item when nothing else is; returns whether it is doing after this pass */
  const start = (item, text) => {
    if (item.status === 'doing') return true;
    if (anyDoing || item.status === 'blocked') return false;
    out.push({ id: item.id, op: 'doing', text });
    anyDoing = true;
    return true;
  };
  /** a step closed on an older commit cannot go straight to doing (wf refuses done -> doing): reopen it for the new run first */
  const reopenIfDone = (step, item, tag, run) => {
    if (item.status !== 'done' || anyDoing) return;
    out.push({ id: step.id, op: 'reopen', text: `new push: ${tag} is ${run.status}` });
    item.status = 'todo';
  };
  for (const step of PIPELINE_STEPS) {
    const item = byId.get(step.id);
    const run = (runsByStep[step.id] ?? [])[0];
    if (!item || !run) continue;
    const tag = `${step.label} run ${run.id} on ${String(run.head_sha).slice(0, 7)}`;
    const proven = String(item.evidence ?? '').includes(String(run.id));
    if (item.status === 'done' && proven) continue;
    if (run.status !== 'completed') {
      const text = `${tag} is ${run.status}`;
      reopenIfDone(step, item, tag, run);
      if (start(item, text))
        out.push({ id: step.id, op: 'note', text, pct: run.status === 'queued' ? 10 : 50 });
    } else if (run.conclusion === 'success') {
      out.push({ id: step.id, op: 'done', text: `${tag} success` });
    } else {
      // a red run is work for the chat, not an owner-gated block: the step stays open (doing) so the wake chain lives on
      const text = `${tag} ${run.conclusion}: fix the root cause and push again`;
      if (String(item.note ?? '').includes(`${tag} ${run.conclusion}`)) continue;
      reopenIfDone(step, item, tag, run);
      if (start(item, text)) out.push({ id: step.id, op: 'note', text, pct: 0 });
    }
  }
  return out;
}

/**
 * owner/repo from a git remote URL. The URL comes from `git config` WITH its trailing newline: without the trim the repo
 * became "owner/repo\n", every gh call failed silently and the pipeline never followed its runs (02.12 root cause).
 */
export function repoOf(remote) {
  return (
    /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\s*$/.exec(String(remote ?? '').trim())?.[1] ?? ''
  );
}

/** Steps of the pushed head whose run is not yet proven in wf (a run exists, the step is not done with that run id). */
export function pendingSteps(items, runsByStep) {
  const byId = new Map(items.map((i) => [i.id, i]));
  return PIPELINE_STEPS.filter((step) => {
    const run = (runsByStep[step.id] ?? [])[0];
    const item = byId.get(step.id);
    if (!run || !item) return false;
    return !(item.status === 'done' && String(item.evidence ?? '').includes(String(run.id)));
  }).map((s) => s.id);
}

let ghFailed = false;
function gh(args, root) {
  try {
    return JSON.parse(
      execFileSync('gh', ['api', ...args], {
        cwd: root,
        encoding: 'utf8',
        timeout: 20000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    );
  } catch {
    ghFailed = true; // an unanswered call is 'unknown', never 'no runs'
    return null;
  }
}

function main() {
  const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const state = JSON.parse(readFileSync(join(root, '.claude', 'state', 'wf.json'), 'utf8'));
  const remote = execFileSync('git', ['-C', root, 'config', '--get', 'remote.origin.url'], {
    encoding: 'utf8',
  });
  const repo = repoOf(remote);
  if (!repo) return;
  // the PUSHED commit decides (local unpushed commits have no runs): main on GitHub; no answer means do nothing this cycle
  const head = gh([`repos/${repo}/git/ref/heads/main`], root)?.object?.sha;
  if (!head) return;
  const runsByStep = {};
  const cache = new Map();
  for (const step of PIPELINE_STEPS) {
    const key = step.workflow;
    if (!cache.has(key))
      cache.set(
        key,
        gh([`repos/${repo}/actions/workflows/${key}/runs?per_page=15&head_sha=${head}`], root)
          ?.workflow_runs ?? [],
      );
    let runs = cache
      .get(key)
      .filter((r) => !step.events || step.events.includes(r.event))
      .slice(0, 5);
    if (step.job)
      runs = runs.filter((r) =>
        (gh([`repos/${repo}/actions/runs/${r.id}/jobs`], root)?.jobs ?? []).some((j) =>
          j.name.toLowerCase().includes(step.job),
        ),
      );
    runsByStep[step.id] = runs;
  }
  // any unanswered GitHub call means "unknown": no transition and no dispatch this cycle
  if (ghFailed) return;
  // the owner's `cpd` word (read from the session transcript) opens a 4 h window, and only for a commit pushed after it
  const stateDir = join(root, '.claude', 'state');
  const at = cpdAt(join(stateDir, 'cpd-ok.json'));
  const sentFile = join(stateDir, 'pipeline-dispatched.json');
  let sent = {};
  try {
    sent = JSON.parse(readFileSync(sentFile, 'utf8'));
  } catch {
    /* nothing sent yet */
  }
  for (const target of dispatchPlan(runsByStep, Boolean(at) && Date.now() - at < CPD_TTL_MS, at)) {
    const key = `${head}:${target}`;
    if (sent[key]) continue; // a dispatch for this exact commit and target was already sent: never twice
    // main must still be the commit whose CI was checked (a push in between would deploy an unchecked commit)
    if (gh([`repos/${repo}/git/ref/heads/main`], root)?.object?.sha !== head) continue;
    try {
      execFileSync(
        'gh',
        [
          'api',
          '-X',
          'POST',
          `repos/${repo}/actions/workflows/deploy-hosting.yml/dispatches`,
          '-f',
          'ref=main',
          '-f',
          `inputs[target]=${target}`,
        ],
        { cwd: root, stdio: 'ignore', timeout: 20000 },
      );
      sent[key] = Date.now();
      writeFileSync(sentFile, JSON.stringify(sent));
    } catch {
      /* retried next cycle */
    }
  }
  // the watchdog and `wf wake` read this: a pushed head whose pipeline is unproven is open work even when every wf item looks closed
  try {
    writeFileSync(
      join(stateDir, 'pipeline-state.json'),
      JSON.stringify({
        head,
        at: Date.now(),
        pending: pendingSteps(state.items ?? [], runsByStep),
      }),
    );
  } catch {
    /* best effort */
  }
  {
    const cpdOpenNow = Boolean(at) && Date.now() - at < CPD_TTL_MS;
    const mkey = `${head}:mutation`;
    if (!sent[mkey] && mutationDispatch(runsByStep, cpdOpenNow, at)) {
      try {
        execFileSync(
          'gh',
          [
            'api',
            '-X',
            'POST',
            `repos/${repo}/actions/workflows/mutation.yml/dispatches`,
            '-f',
            'ref=main',
          ],
          { cwd: root, stdio: 'ignore', timeout: 20000 },
        );
        sent[mkey] = Date.now();
        writeFileSync(sentFile, JSON.stringify(sent));
      } catch {
        /* retried next cycle */
      }
    }
  }
  const ciRun = (runsByStep['ci.1'] ?? [])[0];
  const ciJobs = ciRun
    ? ((gh([`repos/${repo}/actions/runs/${ciRun.id}/jobs?per_page=100`], root) ?? {}).jobs ?? [])
    : [];
  const wf = join(HERE, 'wf.mjs');
  const run = (args) =>
    execFileSync(process.execPath, [wf, ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: root },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30000,
    });
  const actions = [
    ...plan(state.items ?? [], runsByStep),
    ...gatePlan(state.items ?? [], ciRun, ciJobs),
  ];
  for (const a of actions) {
    try {
      if (a.op === 'doing') run(['doing', a.id, '--note', a.text]);
      else if (a.op === 'note') run(['note', a.id, a.text, '--pct', String(a.pct ?? 50)]);
      else if (a.op === 'reopen') run(['reopen', a.id, '--reason', a.text]);
      else if (a.op === 'done') run(['done', a.id, '--evidence', a.text]);
      else run(['block', a.id, '--needs', 'cpd', '--reason', a.text]);
    } catch (e) {
      // a refused transition is retried next cycle; the reason is kept for the owner and for the next audit
      try {
        appendFileSync(
          join(root, '.claude', 'state', 'pipeline-sync.log'),
          `${new Date().toISOString()} ${a.op} ${a.id}: ${String(e?.stderr || e?.message || e).slice(0, 300)}\n`,
        );
      } catch {
        /* best effort */
      }
    }
  }
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === process.argv[1] &&
  existsSync(process.argv[1])
)
  main();

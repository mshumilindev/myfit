#!/usr/bin/env node
/**
 * owner 02.12 (R.252): CI, deploys and mutation testing move through wf by script, never by the chat remembering.
 * For the pushed HEAD, each pipeline step follows its GitHub run: queued/running -> doing (+ note), success -> done with the
 * run id as evidence, failure -> blocked with the run id. Run by the watchdog daemon every cycle; `plan` is pure and tested.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** wf item id -> which GitHub workflow proves it. `job` narrows deploy runs to the target. */
export const PIPELINE_STEPS = [
  { id: 'ci.1', workflow: 'ci.yml', label: 'CI', events: ['push', 'pull_request'] },
  { id: 'deploy-test.1', workflow: 'deploy-hosting.yml', label: 'Deploy test', job: 'test' },
  { id: 'deploy-prod.1', workflow: 'deploy-hosting.yml', label: 'Deploy prod', job: 'prod' },
  {
    id: 'gate.20',
    workflow: 'mutation.yml',
    label: 'Stryker',
    events: ['workflow_dispatch', 'push'],
  },
];

/**
 * @param {any[]} items wf items  @param {Record<string, any[]>} runsByStep newest first, runs of the pushed HEAD only
 * @returns {{id:string, op:'doing'|'note'|'done'|'block', text:string, pct?:number}[]}
 */
export function plan(items, runsByStep) {
  const out = [];
  const byId = new Map(items.map((i) => [i.id, i]));
  const anyDoing = items.some((i) => i.status === 'doing');
  for (const step of PIPELINE_STEPS) {
    const item = byId.get(step.id);
    const run = (runsByStep[step.id] ?? [])[0];
    if (!item || !run) continue;
    const tag = `${step.label} run ${run.id} on ${String(run.head_sha).slice(0, 7)}`;
    const proven = String(item.evidence ?? '').includes(String(run.id));
    if (run.status !== 'completed') {
      if (item.status === 'done' && proven) continue;
      if (item.status !== 'doing' && !anyDoing && item.status !== 'blocked')
        out.push({ id: step.id, op: 'doing', text: `${tag} is ${run.status}` });
      out.push({
        id: step.id,
        op: 'note',
        text: `${tag} is ${run.status}`,
        pct: run.status === 'queued' ? 10 : 50,
      });
    } else if (run.conclusion === 'success') {
      if (item.status === 'done' && proven) continue;
      out.push({ id: step.id, op: 'done', text: `${tag} success` });
    } else if (item.status !== 'blocked') {
      out.push({
        id: step.id,
        op: 'block',
        text: `${tag} ${run.conclusion}: fix the root cause and push again`,
      });
    }
  }
  return out;
}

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
    return null;
  }
}

function main() {
  const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const state = JSON.parse(readFileSync(join(root, '.claude', 'state', 'wf.json'), 'utf8'));
  const head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const remote = execFileSync('git', ['-C', root, 'config', '--get', 'remote.origin.url'], {
    encoding: 'utf8',
  });
  const repo = /github\.com[:/]([^/]+\/[^/.]+)/.exec(remote)?.[1];
  if (!repo) return;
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
    let runs = cache.get(key).filter((r) => !step.events || step.events.includes(r.event));
    if (step.job)
      runs = runs.filter((r) =>
        (gh([`repos/${repo}/actions/runs/${r.id}/jobs`], root)?.jobs ?? []).some((j) =>
          j.name.toLowerCase().includes(step.job),
        ),
      );
    runsByStep[step.id] = runs;
  }
  const wf = join(HERE, 'wf.mjs');
  const run = (args) =>
    execFileSync(process.execPath, [wf, ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: root },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  for (const a of plan(state.items ?? [], runsByStep)) {
    try {
      if (a.op === 'doing') run(['doing', a.id, '--note', a.text]);
      else if (a.op === 'note') run(['note', a.id, a.text, '--pct', String(a.pct ?? 50)]);
      else if (a.op === 'done') run(['done', a.id, '--evidence', a.text]);
      else run(['block', a.id, '--needs', 'cpd', '--reason', a.text]);
    } catch {
      /* a refused transition is retried next cycle */
    }
  }
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === process.argv[1] &&
  existsSync(process.argv[1])
)
  main();

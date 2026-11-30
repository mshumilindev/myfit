/**
 * Mechanical enforcement of owner rules (owner 30.11): rules live HERE, in scripts, not in CLAUDE.md prose.
 * Pure functions; the hooks and the wf CLI call them. Each rule has an id so a block names the rule it enforces.
 */
import { stageBaseOf, guessStage } from './wf-core.mjs';

const CYRILLIC = /[Ѐ-ӿ]/;

/** E1: wf item texts, notes and reasons are English (progress-reporting.md, owner 28.11/30.11). */
export function englishOnly(event) {
  for (const k of ['text', 'reason', 'note']) {
    const v = event?.[k];
    if (typeof v === 'string' && CYRILLIC.test(v))
      return `E1 english-only: the ${k} of a wf entry must be English (short English summary, not the raw message)`;
  }
  return null;
}

/** E2/E3: closing a Spike or a Risk item needs evidence that names what the rules demand. */
export function evidenceRule(item, event) {
  if (!item || event?.type !== 'done' || item.na || /^R\.\d+$/.test(item.id)) return null;
  const base = stageBaseOf(guessStage(item));
  const ev = String(event.evidence ?? '');
  if (base === 'Spike' && !(/interaction|взаємод/i.test(ev) && /role|роль|роли/i.test(ev)))
    return `E2 spike: evidence must cite the «Interaction with existing» section and the role × (creates / sees / changes / consent / without addon) table (CLAUDE.md spike rule)`;
  if (base === 'Risk' && !(/risk|ризик/i.test(ev) && /regress|регрес|baseline/i.test(ev)))
    return `E3 risk: evidence must name the risk register and the regression plan/baseline (risk-assessment.md)`;
  return null;
}

const STATE = /(\.claude\/state\/|wf\.json|wf-events\.jsonl|\.devflow\/mirror)/;
export const CPD_TTL_MS = 4 * 3_600_000;

/** E4: the wf state is event-sourced; nothing but the wf CLI may write it. E5: push/deploy only after the owner's `cpd`. */
export function toolRule({ tool, input = {}, cpdAt = 0, now = Date.now() }) {
  if (tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit' || tool === 'NotebookEdit') {
    const p = String(input.file_path ?? '');
    if (/\.claude\/state\/(wf\.json|wf-events\.jsonl)$/.test(p) || /\.devflow\/mirror\//.test(p))
      return `E4 state: ${p} is event-sourced; only the wf CLI may change it (wf add/done/skip/block…)`;
    return null;
  }
  if (tool === 'Bash') {
    const c = String(input.command ?? '');
    if (stateWrite(c))
      return 'E4 state: the wf state files are event-sourced; do not write them with shell tools, use the wf CLI';
    if (isGatedPush(c) && !(cpdAt && now - cpdAt < CPD_TTL_MS))
      return 'E5 cpd: push/deploy/tag/dispatch is allowed only after the owner wrote `cpd` in chat (CLAUDE.md, release rules)';
  }
  return null;
}

/** E6: exactly one item is `doing` at a time (progress-reporting.md); --force and --live do not lift it. */
export function singleDoing(state, event) {
  if (event?.type !== 'doing') return null;
  const other = state.items.find((i) => i.status === 'doing' && i.id !== event.item);
  return other
    ? `E6 one-doing: ${other.id} is already in progress; finish it (wf done/block/skip) or wf unstart ${other.id} first`
    : null;
}

/** E7: an open owner request (R.n) comes before any other work: start it, close it with proof, or block/skip it with a reason. */
export function ownerFirst(state, event) {
  if (event?.type !== 'doing') return null;
  if (/^R\.\d+$/.test(String(event.item)) || event.live) return null;
  const mine = state.items.find((i) => i.id === event.item);
  if (mine?.qaOf && /^R\.\d+$/.test(String(mine.qaOf))) return null;
  const open = state.items.find(
    (i) => /^R\.\d+$/.test(i.id) && i.status === 'todo' && !i.locked && !i.optional,
  );
  return open
    ? `E7 owner-first: owner request ${open.id} is still To do; do it (wf doing ${open.id}), close it with proof (wf done ${open.id} --evidence "commit <sha>"), or wf skip/block it with a reason before starting ${event.item}`
    : null;
}

const stripQuoted = (c) => c.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
const GIT_PUSH = /(^|[;&|(]\s*|\s)git(\s+-[cC]\s+\S+|\s+--[\w-]+(=\S+)?)*\s+push\b/;
const OTHER_PUSH =
  /(\bfirebase\s+deploy\b|\bgh\s+api\b[^|;&]*(dispatches|git\/refs)|\bgh\s+release\s+create\b)/;
/** E5 for a Bash command: true when it pushes or deploys outside the wf-state branch. */
export function isGatedPush(command) {
  const c = stripQuoted(String(command ?? ''));
  if (OTHER_PUSH.test(c)) return true;
  if (!GIT_PUSH.test(c)) return false;
  const refs =
    c
      .split(/\bpush\b/)[1]
      ?.split(/[;&|]/)[0]
      ?.trim()
      .split(/\s+/)
      .filter((a) => a && !a.startsWith('-')) ?? [];
  const targets = refs.slice(1).map((r) =>
    r
      .split(':')
      .pop()
      .replace(/^refs\/heads\//, ''),
  );
  return !(targets.length > 0 && targets.every((t) => t === 'wf-state'));
}

/** E4 for a Bash command: a shell write whose target is a wf state file (reads and `wf` calls are fine). */
export function stateWrite(command) {
  const c = stripQuoted(String(command ?? ''));
  return c
    .split(/[;&|]+/)
    .map((seg) => seg.trim())
    .some((seg) => {
      if (/^(node\s+\S*wf\.mjs|wf)\s/.test(seg) || !STATE.test(seg)) return false;
      if (
        /(\bsed\s+-i|\bperl\s+-i|\btee\b|>>?\s*\S*(wf\.json|wf-events|\.claude\/state))/.test(seg)
      )
        return true;
      // mv/cp/rm only when a state path is the TARGET (last argument), rm any state path
      const m = seg.match(/^(mv|cp|rm)\b(.*)$/);
      if (!m) return /(writeFile|\.write\(|open\([^)]*['"][wa]['"])/.test(seg);
      const args = m[2]
        .trim()
        .split(/\s+/)
        .filter((a) => !a.startsWith('-'));
      return m[1] === 'rm'
        ? args.some((a) => STATE.test(a))
        : STATE.test(args[args.length - 1] ?? '');
    });
}

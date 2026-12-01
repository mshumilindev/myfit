/**
 * Mechanical enforcement of owner rules (owner 30.11): rules live HERE, in scripts, not in CLAUDE.md prose.
 * Pure functions; the hooks and the wf CLI call them. Each rule has an id so a block names the rule it enforces.
 */
import { stageBaseOf, guessStage, hasNoUiProof } from './wf-core.mjs';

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
  // E8 (owner 30.11): UI work is built FROM the approved canvas boards, never from memory, and is closed only by a pixel-perfect PASS
  const uiWork = /widget|bento|tile|screen|layout|canvas|design|dashboard|visual|\bui\b/i.test(
    String(item.text ?? ''),
  );
  const uiStage =
    ['Development', 'Design QA', 'Development QA'].includes(base) ||
    /^(qa|dq)\./.test(String(item.id));
  if (
    uiWork &&
    uiStage &&
    !item.na &&
    !hasNoUiProof(ev) &&
    !(/board|canvas|\.dc\.html/i.test(ev) && /pixel/i.test(ev) && /pass/i.test(ev))
  )
    return 'E8 canvas-pixel: UI work is closed only with evidence that names the canvas board(s) it was built from, the pixel-perfect comparison against them and the verdict PASS (loop fix -> compare until PASS)';
  return null;
}

const STATE = /(\.claude\/state\b|wf\.json|wf-events\.jsonl|\.devflow\/mirror)/;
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
const GIT_PUSH = /(^|[^\w-])git(\s+-[cC]\s+\S+|\s+--[\w-]+(=\S+)?)*\s+push\b/;
const OTHER_PUSH =
  /(\bfirebase(-tools)?\s+(hosting:channel:)?deploy\b|\bnpm\s+run\s+deploy\b|\bgh\s+workflow\s+run\b|\bgh\s+release\b|\bgh\s+api\b[^|;&]*(dispatches|git\/refs|releases|-X\s*(POST|PUT|PATCH|DELETE))|\bgit\s+tag\b)/;
const WRAPPER = /\b(sh|bash|zsh|dash|eval|xargs|env|python3?|node)\b/;
const SINGLE = /^[^;&|\n`$<>()]*$/;
/** E5 for a Bash command: true when it pushes or deploys outside the wf-state branch. Conservative: unknown shapes are gated. */
export function isGatedPush(command) {
  const raw = String(command ?? '');
  const c = stripQuoted(raw);
  const mentions = (re) => re.test(c) || (WRAPPER.test(c) && re.test(raw));
  if (mentions(OTHER_PUSH)) return true;
  if (!mentions(GIT_PUSH)) return false;
  // the only allowed push: one plain `git push <remote> <ref>…` where every ref is wf-state, no flags that widen it
  if (!SINGLE.test(c) || WRAPPER.test(c.replace(/^\s*git\b/, ''))) return true;
  const after = c.split(/\bpush\b/)[1] ?? '';
  const words = after.trim().split(/\s+/).filter(Boolean);
  if (
    words.some(
      (w) =>
        /^--?(all|mirror|tags|follow-tags|delete|d|prune|force|f|force-with-lease)/.test(w) ||
        w.startsWith('+') ||
        w.startsWith(':') ||
        w === '--atomic',
    )
  )
    return true;
  const refs = words.filter((w) => !w.startsWith('-'));
  const targets = refs.slice(1).map((r) =>
    r
      .split(':')
      .pop()
      .replace(/^refs\/heads\//, ''),
  );
  return !(targets.length > 0 && targets.every((t) => t === 'wf-state'));
}

/** E4 for a Bash command: anything that is not a plain reader/wf call but touches a wf state file is a write. */
const READERS =
  /^(cat|head|tail|less|more|grep|rg|ls|wc|jq|diff|stat|file|sha\w*sum|md5sum|find|test|\[|echo|printf)\b/;
export function stateWrite(command) {
  const raw = String(command ?? '');
  if (!STATE.test(raw)) return false;
  const c = stripQuoted(raw);
  if (/^\s*(node\s+\S*wf\.mjs|wf)\s/.test(c) && !/[;&|\n]/.test(c)) return false;
  // any redirect whose target is a state path or a variable
  if (/>>?\|?\s*(["']?\$|\S*(wf\.json|wf-events|\.claude\/state|\.devflow\/mirror))/.test(raw))
    return true;
  const segs = raw
    .split(/[;&|\n]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  return segs.some((seg) => {
    if (!STATE.test(seg)) return false;
    if (/^(node\s+\S*wf\.mjs|wf)\s/.test(seg)) return false;
    if (/^cp\b/.test(seg)) {
      const args = seg
        .split(/\s+/)
        .slice(1)
        .filter((a) => !a.startsWith('-'));
      return STATE.test(args[args.length - 1] ?? '');
    }
    if (/^sed\b/.test(seg)) return /\s-\w*i/.test(seg);
    if (/^(node|python3?)\b/.test(seg))
      return /(write|unlink|rename|rmSync|copyFile|truncate|remove|open\([^)]*['"][wax+])/i.test(
        seg,
      );
    if (/^find\b/.test(seg)) return /(-delete|-exec)/.test(seg);
    return !READERS.test(seg);
  });
}

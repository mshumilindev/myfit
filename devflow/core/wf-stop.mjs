/**
 * SPO-639 (WF-C): Stop-hook decision. Pure: given the hook input and the wf state, say whether the turn may end.
 * Blocks only when ALL hold: a task is active, there are open items without a blocker, the state was touched recently
 * (a stale state from another day never traps an unrelated chat), and this is not already a hook-forced continuation
 * (`stop_hook_active`, which prevents endless loops; the external loop re-enters instead).
 */
import {
  nextItem,
  staleItems,
  stageBaseOf,
  guessStage,
  stageNameOf,
  isLockedNow,
  IRREVERSIBLE_RE,
  WATCHDOG_MISSING,
} from './wf-core.mjs';

export const FRESH_MS = 6 * 60 * 60 * 1000;

export function decideStop({ input = {}, state, mtimeMs, now = Date.now() }) {
  if (!state || !state.task || !Array.isArray(state.items))
    return { block: false, reason: 'no active task' };
  // owner 30.11: a pending approval stops all work; the turn ends so the owner sees and answers it
  if (state.items.some((i) => i.needsApproval))
    return {
      block: false,
      reason: 'waiting for the owner approval: all work is stopped by design',
    };
  // Paused (owner 30.11): every item in progress waits for the owner's answer, so the turn may end and the owner sees the question
  {
    const running = state.items.filter((i) => i.status === 'doing');
    if (running.length > 0 && running.every((i) => i.paused))
      return {
        block: false,
        reason: 'paused: waiting for the owner answer to the question on the card',
      };
  }
  // Work already started is never left idle: an item in progress blocks the stop even on a repeated stop attempt.
  // The only ways out are the honest ones: `wf done --evidence` (finished) or `wf block`/`wf skip` with a reason.
  // Hard rule (owner, 29.11): no scheduled Watchdog registered for the task means the turn does not end.
  if (!state.watchdog && !(typeof mtimeMs === 'number' && now - mtimeMs > FRESH_MS))
    return { block: true, reason: `wf: ${WATCHDOG_MISSING}` };
  const inProgress = state.items.find((i) => i.status === 'doing');
  if (inProgress && !(typeof mtimeMs === 'number' && now - mtimeMs > FRESH_MS)) {
    return {
      block: true,
      reason: `wf: Далі: ${inProgress.id} (in progress, ${stageNameOf(inProgress)}). Work that has started is not left idle: attach active monitoring now (Monitor on the running job, test run, CI run or deploy; poll its output), keep working until it is green, then wf done ${inProgress.id} --evidence "<proof>". If it cannot move, wf block ${inProgress.id} --needs <who> --reason "<why>". For cpd: do not stop until CI and the deploy are fully green.`,
    };
  }
  if (input.stop_hook_active) return { block: false, reason: 'already continued once' };
  if (typeof mtimeMs === 'number' && now - mtimeMs > FRESH_MS)
    return { block: false, reason: 'stale state' };
  const open = [
    ...state.items.filter(
      (i) =>
        (i.status === 'todo' && !i.optional && !isLockedNow(state.items, i)) ||
        i.status === 'doing',
    ),
    // outdated tests are open work too (CI and deploys wait for the owner's cpd instead)
    ...staleItems(state).filter((i) =>
      ['Tests', 'Development QA'].includes(stageBaseOf(guessStage(i))),
    ),
  ];
  // A blocker only the tools can lift (`access`) or one with no stated reason is not a real wait for the owner
  // (CLAUDE.md «Без підтверджень»): re-check it, lift it and finish the item before the turn may end.
  const weak = state.items.filter(
    (i) =>
      i.status === 'blocked' &&
      (i.needs === 'access' ||
        (i.needs && !String(i.reason ?? '').trim()) ||
        (i.needs === 'irreversible' && !IRREVERSIBLE_RE.test(String(i.reason ?? '')))),
  );
  // After a real deploy to prod (cpd finished) everything that was blocked "until cpd" is re-checked: the turn does not end
  // while such an item sits blocked on a wait that no longer exists.
  const deployed = state.items.some(
    (i) => i.status === 'done' && stageBaseOf(guessStage(i)) === 'Deploy prod' && i.doneAt,
  );
  const afterCpd = deployed
    ? state.items.filter(
        (i) =>
          i.status === 'blocked' &&
          i.needs === 'cpd' &&
          stageBaseOf(guessStage(i)) !== 'Deploy prod' &&
          stageBaseOf(guessStage(i)) !== 'Deploy test' &&
          stageBaseOf(guessStage(i)) !== 'CI',
      )
    : [];
  if (open.length === 0 && afterCpd.length > 0) {
    return {
      block: true,
      reason: `wf: cpd is done, so go back to what was blocked on it: ${afterCpd.map((i) => i.id).join(', ')}. For each: wf unblock <id>, do it, wf done <id> --evidence "<proof>"; if it still cannot move, say exactly why in wf block --reason.`,
    };
  }
  if (open.length === 0 && weak.length > 0) {
    return {
      block: true,
      reason: `wf: пункт ${weak[0].id} заблокований без вагомої причини (needs=${weak[0].needs}). Перевір, чи блокер ще актуальний: якщо його можна зняти інструментами, зроби wf unblock ${weak[0].id} і виконай пункт до доказу; справжній блокер (незворотне, юридичне, недоступний доступ) познач з --reason.`,
    };
  }
  if (open.length === 0) return { block: false, reason: 'nothing open' };
  const next = nextItem(state) ?? open[0];
  // The one allowed pause: a category just closed (every item of it done) and nothing is in progress.
  // Between items of a category the turn never ends.
  const atBoundary =
    state.boundary &&
    !open.some((i) => i.status === 'doing') &&
    stageNameOf(next) !== state.boundary.stage;
  if (atBoundary)
    return {
      block: false,
      reason: `category boundary: «${state.boundary.stage}» closed; next category «${stageNameOf(next)}» (${next.id})`,
    };
  return {
    block: true,
    reason: `wf: задача ${state.task.id} має ${open.length} відкритих пунктів без блокера. Категорія «${stageNameOf(next)}» не закрита. Далі: ${next.id}. Не завершуй хід: виконай пункт до доказу (wf done --evidence); пауза дозволена лише коли закрита вся категорія; блокери збери одним пакетом (wf block).`,
  };
}

/**
 * Capture degradation (SPO-639 W21 L8): the recorder is not registered or keeps failing. Blocks the stop at most once per
 * session (`warnedSid` is the session already told), so a broken recorder can never trap a chat.
 */
export function decideDegraded({ input = {}, degraded = [], warnedSid = null }) {
  if (!degraded.length || input.stop_hook_active) return { block: false };
  const sid = typeof input.session_id === 'string' ? input.session_id : 'unknown';
  if (warnedSid === sid) return { block: false };
  return {
    block: true,
    sid,
    reason: `ЗАПИС ЗАХВОРІВ: ${degraded.join('; ')}. Виправ це першим (docs/specs/SPO-639-W21-capture-reliability.md); повторно цей блок не показується.`,
  };
}

/**
 * Mandatory widget summary: a live task without the one-line description for the widget card may not end the
 * turn. Once per hook run (`stop_hook_active` lets the next stop through), and never for a stale state.
 * `linearSummary` is the text already pulled from Linear for this task (counts as present).
 */
export function decideSummary({
  input = {},
  state,
  mtimeMs,
  now = Date.now(),
  linearSummary = '',
}) {
  if (input.stop_hook_active) return { block: false, reason: 'already continued once' };
  if (!state?.task || !Array.isArray(state.items))
    return { block: false, reason: 'no active task' };
  if (typeof mtimeMs === 'number' && now - mtimeMs > FRESH_MS)
    return { block: false, reason: 'stale state' };
  if (String(state.task.summary ?? linearSummary ?? '').trim())
    return { block: false, reason: 'has summary' };
  return {
    block: true,
    reason: `wf: задача ${state.task.id} без короткого опису для віджета. Напиши один рядок (≤120 символів, англійською, що це й навіщо): node scripts/wf.mjs summary "<текст>", і додай блок «Widget summary» в опис задачі в Linear.`,
  };
}

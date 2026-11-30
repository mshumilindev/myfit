/**
 * Owner messages that arrive MID-TURN never reach the UserPromptSubmit hook: the transcript holds them as
 * `queued_command` attachments. This module reads them back so every one becomes a wf item (R.n) anyway.
 * Pure helpers, no side effects except the optional cursor file; nothing here may throw into a session.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const SKIP =
  /^(cpd|ok|ок|так|ні|ага|дякую|дяки|thanks|yes|no|continue|<|this session is being continued)\W*$|^<|^this session is being continued/i;

/** Texts of mid-turn owner messages newer than `since` (ISO string), oldest first. */
export function queuedMessages(transcript, since) {
  const out = [];
  for (const line of transcript.split('\n')) {
    if (!line.includes('queued_command')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const a = o?.attachment;
    if (a?.type !== 'queued_command' || a.origin?.kind !== 'human') continue;
    const ts = String(a.timestamp ?? o.timestamp ?? '');
    if (!ts || ts <= since) continue;
    const blocks = Array.isArray(a.prompt) ? a.prompt : [{ text: String(a.prompt ?? '') }];
    const text = blocks
      .map((b) => String(b?.text ?? ''))
      .filter((t) => !t.trimStart().startsWith('<system-reminder>'))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    out.push({ ts, text });
  }
  return out.sort((x, y) => x.ts.localeCompare(y.ts));
}

/** Delivery-probe texts the widget sends into the chat (never a task). */
const PROBE = /WIDGET-(START-TEST|PROBE)/i;
/** A message is a task only when it asks for something: an imperative / need / wish marker (uk + en), or a bud: command. */
const TASK =
  /(треба|потрібно|необхідно|має |мають |мусить|повинн|зроби|зробити|додай|додати|виправ|перевір|прибер|змін[иі]|створ[иі]|переробі|оновi|онови|запусти|покажи|поверни|відкрий|заміни|видали|перенеси|налаштуй|хочу|хотів би|можливість|давай|роби |ганяй|шукай|\bfix\b|\badd\b|\bmake\b|\bshould\b|\bmust\b|\bneed\b|\bcreate\b|\bremove\b|\bchange\b|\bcheck\b|\bimplement\b|\bupdate\b|\bbuild\b|\bdo not\b|\bstop\b|\bplease\b)/i;
/**
 * Owner 30.11 (R.213): a message that is a prompt the widget generated and the owner copied back is NOT a new request:
 * the chat just picks up the step/question it names. Every widget prompt (wf-snapshot.mjs, ProgressWidget.swift) carries
 * one of these stable markers; the intake checks them for EVERY owner message before anything is filed.
 */
const WIDGET_PROMPT = [
  /^[\w.-]+: do the next step now\. Stage .+, step [\w.-]+:/i,
  /^[\w.-]+: step [\w.-]+ \(.*\) is (in progress|blocked, waiting on)/i,
  /^[\w.-]+: every step is done\. Verify each acceptance criterion/i,
  /^[\w.-]+: paused and waiting for my answer:/i,
  /^[\w.-]+ [\w.-]+: [\s\S]*\bMy answer:\s*$/i,
  /^[\w.-]+: I APPROVE [\w.-]+ \(.*This message is my approval/i,
  /^[\w.-]+: run the queue now\. Run node scripts\/wf\.mjs runq/i,
  /^[\w.-]+: [\w.-]+ \(.*\) is (blocked|outdated)\. .*Prove it with wf done --evidence/i,
  /^[\w.-]+: re-verify [\w.-]+ \(.*First run wf reverify/i,
  /Reopen skipped items that are still needed, prove each with wf done --evidence, add anything new to wf/i,
];
/** Unique marker every generated prompt starts with (owner 30.11: stable ids in the DB, the widget and the copy-paste): [wfp:<kind>:<id>] */
export const wfp = (kind, id) => `[wfp:${kind}:${id}] `;
const WFP = /^\s*\[wfp:([a-z]+):([\w.-]+)\]/;
export const isWidgetPrompt = (text) =>
  WFP.test(String(text ?? '')) || WIDGET_PROMPT.some((re) => re.test(String(text ?? '')));
/** The step id a copied widget prompt names (null for question/finish prompts). */
export const widgetPromptStep = (text) => {
  const m = WFP.exec(String(text ?? ''));
  if (m) return ['step', 'cont', 'blocked', 'retry', 'reverify'].includes(m[1]) ? m[2] : null;
  return /\bstep ([\w.-]+)(?::| \()/i.exec(String(text ?? ''))?.[1] ?? null;
};
export const worthAdding = (text) =>
  !isWidgetPrompt(text) &&
  text.length > 4 &&
  text.length < 1500 &&
  !SKIP.test(text) &&
  !PROBE.test(text) &&
  (TASK.test(text) || /^\s*bud\s*:/i.test(text));
/** `bud: <text>` (blocked until done): the owner's command that files everything after it as locked work. */
export const budOf = (text) => /^\s*bud\s*:\s*(\S[\s\S]*)$/i.exec(text)?.[1]?.trim() ?? null;
export const budLabelOf = (text) => `Later: ${text.slice(0, 90)}`;
export const labelOf = (text) => `Owner request: ${text.slice(0, 90)}`;

/**
 * Which stage an owner message belongs to (owner 29.11, hard rule): a request about how something LOOKS or behaves visually
 * (design, concept, mockup, canvas, hover/animation, layout of a view, cluster views) is a Design item, not Development.
 * A bug/fix/test/deploy marker keeps it Development even when it mentions UI words.
 */
const DESIGN =
  /(дизайн|design|концепт|макет|mock-?up|wireframe|канвас|canvas|design lab|ховер|hover|анімац|animation|вигляд|виглядат|стиль|стилі|шрифт|іконк|кольор|відступ|розкладк|кластер|\bui\b|\bux\b|treemap|\bкіт\b|компонент)/i;
const DEV_MARKER =
  /(виправ|\bfix\b|баг|\bbug\b|помилк|не працю|зламан|тест\b|\btests?\b|коміт|деплой|\bcpd\b|\bpush\b|рефактор|watchdog|вотчдог|\bwf\b|хук|hook)/i;
export const stageOfMessage = (text) =>
  DESIGN.test(text) && !DEV_MARKER.test(text) ? 'Design' : 'Development';

/** Cursor file: the timestamp of the last message handled. First run starts 20 minutes back so history is not replayed. */
export function readCursor(file, now = Date.now()) {
  try {
    if (existsSync(file)) return String(JSON.parse(readFileSync(file, 'utf8')).ts ?? '');
  } catch {
    /* fall through to the default */
  }
  return new Date(now - 20 * 60000).toISOString();
}
export function writeCursor(file, ts) {
  try {
    writeFileSync(file, JSON.stringify({ ts }));
  } catch {
    /* best-effort */
  }
}

/** Human prompts that opened a turn (they are plain `user` entries; mid-turn ones are `queued_command`, see above). */
export function turnPrompts(transcript, since) {
  const out = [];
  for (const line of transcript.split('\n')) {
    if (!line.startsWith('{"parentUuid"') && !line.includes('"type":"user"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o?.type !== 'user' || o.isMeta || o.isSidechain) continue;
    const c = o.message?.content;
    const blocks = typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : [];
    if (blocks.some((b) => b?.type === 'tool_result')) continue;
    const ts = String(o.timestamp ?? '');
    if (!ts || ts <= since) continue;
    const text = blocks
      .filter((b) => b?.type === 'text')
      .map((b) => String(b.text ?? ''))
      .filter((t) => !t.trimStart().startsWith('<system-reminder>'))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (text) out.push({ ts, text });
  }
  return out;
}

/** Every owner message of the session after `since`: mid-turn and turn-opening ones, oldest first. */
export const ownerMessages = (transcript, since) =>
  [...queuedMessages(transcript, since), ...turnPrompts(transcript, since)].sort((x, y) =>
    x.ts.localeCompare(y.ts),
  );

const tokens = (t) =>
  new Set(
    String(t)
      .toLowerCase()
      .replace(/^owner request:\s*/, '')
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 5)
      .map((w) => w.slice(0, 5)),
  );

/**
 * A follow-up to work that is still open does not get a square of its own: it is folded into the newest open owner item
 * it shares a topic word with (owner, 29.11: "do not make a task for every sneeze"). Returns that item or null.
 */
export function mergeHost(items, text) {
  const mine = tokens(text);
  if (!mine.size) return null;
  const hosts = items
    .filter((i) => /^R\.\d+$/.test(i.id) && (i.status === 'doing' || i.status === 'todo'))
    .sort((a, b) => Number(b.id.slice(2)) - Number(a.id.slice(2)));
  return hosts.find((h) => [...tokens(h.text)].some((w) => mine.has(w))) ?? null;
}

/** The host text after folding a follow-up in (kept within the 300-character item limit). */
export function mergedText(hostText, followUp) {
  const add = String(followUp).replace(/\s+/g, ' ').trim().slice(0, 70);
  return `${hostText} + ${add}`.slice(0, 300);
}

/** A request that extends the previous one ("і ще", "також", "до речі", "доповни") is filed as an amendment, not as new work. */
const AMEND =
  /^\s*(і\s+ще|ще\s|також|до речі|і\s+одразу|і\s+тоді|доповни|додай\s+(ще|туди|до)|а\s+також|and also|also\b|in addition)/i;
export const amendsOf = (text) => AMEND.test(String(text ?? ''));

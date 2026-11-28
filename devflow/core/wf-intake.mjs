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
export const worthAdding = (text) =>
  text.length > 4 &&
  text.length < 1500 &&
  !SKIP.test(text) &&
  !PROBE.test(text) &&
  (TASK.test(text) || /^\s*bud\s*:/i.test(text));
/** `bud: <text>` (blocked until done): the owner's command that files everything after it as locked work. */
export const budOf = (text) => /^\s*bud\s*:\s*(\S[\s\S]*)$/i.exec(text)?.[1]?.trim() ?? null;
export const budLabelOf = (text) => `Later: ${text.slice(0, 90)}`;
export const labelOf = (text) => `Owner request: ${text.slice(0, 90)}`;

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

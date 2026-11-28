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

export const worthAdding = (text) => text.length > 4 && text.length < 1500 && !SKIP.test(text);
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

/**
 * E5 without Claude hooks (cloud sessions run none): the owner's word `cpd` is found in the session transcript itself,
 * and git's own pre-push hook asks. Used by the git hook and by the Claude PreToolUse hook alike.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const CPD_WORD = /(^|[\s,.;:!?])cpd($|[\s,.;:!?])/i;
/** `cpd` is a COMMAND only when it opens or closes a short message; a mention inside a long text («skip what waits for cpd») is not. */
export const isCpdCommand = (text) => {
  const t = String(text ?? '').trim();
  return t.length <= 200 && CPD_WORD.test(t) && (/^cpd\b/i.test(t) || /\bcpd[\s.!]*$/i.test(t));
};
export const CPD_TTL_MS = 4 * 3_600_000;

/** Timestamp (ms) of the owner's newest chat message containing `cpd`, read from the newest session transcript; 0 if none. */
export function cpdFromTranscript(root = join(homedir(), '.claude', 'projects')) {
  try {
    if (!existsSync(root)) return 0;
    let newest = null;
    for (const d of readdirSync(root)) {
      const dir = join(root, d);
      if (!statSync(dir).isDirectory()) continue;
      for (const f of readdirSync(dir)) {
        if (!f.endsWith('.jsonl')) continue;
        const m = statSync(join(dir, f)).mtimeMs;
        if (!newest || m > newest.m) newest = { p: join(dir, f), m };
      }
    }
    if (!newest) return 0;
    let at = 0;
    for (const line of readFileSync(newest.p, 'utf8').split('\n')) {
      if (!line.includes('cpd')) continue;
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      if (e?.type !== 'user' || e.isMeta || e.toolUseResult) continue;
      const c = e.message?.content;
      const text =
        typeof c === 'string'
          ? c
          : Array.isArray(c)
            ? c
                .filter((b) => b?.type === 'text')
                .map((b) => b.text)
                .join('\n')
            : '';
      // the owner's own words only: tool results and injected reminders are not him
      if (/^\s*</.test(text) && !/<\/system-reminder>\s*\S/.test(text)) continue;
      const ownText = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '');
      if (isCpdCommand(ownText)) at = Math.max(at, Date.parse(e.timestamp) || 0);
    }
    return at;
  } catch {
    return 0;
  }
}

/** Newest known cpd moment: the hook marker file or the transcript, whichever is later. */
export function cpdAt(markerFile, transcriptRoot) {
  let m = 0;
  try {
    if (markerFile && existsSync(markerFile))
      m = Number(JSON.parse(readFileSync(markerFile, 'utf8')).at) || 0;
  } catch {
    m = 0;
  }
  return Math.max(m, cpdFromTranscript(transcriptRoot));
}

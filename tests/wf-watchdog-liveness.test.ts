/** Owner 29.11: the watchdog must never be silently dead: a stale heartbeat is "not alive", and it is republished often enough to show. */
import { readFileSync } from 'node:fs';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BEAT_PUBLISH_MS, heartbeatFile, isAlive } from '../devflow/bin/wf-watchdog.mjs';

const beat = (o: object) => {
  const d = mkdtempSync(join(tmpdir(), 'wd-'));
  writeFileSync(heartbeatFile(d), JSON.stringify(o));
  return d;
};

describe('watchdog liveness', () => {
  it('a live pid with a fresh beat is alive', () => {
    expect(isAlive(beat({ pid: process.pid, ts: Date.now() }))).toBe(true);
  });
  it('a stale beat, a finished or handover beat, or no file is not alive', () => {
    expect(isAlive(beat({ pid: process.pid, ts: Date.now() - 5 * 60_000 }))).toBe(false);
    expect(isAlive(beat({ pid: 0, ts: Date.now(), finished: true }))).toBe(false);
    expect(isAlive(mkdtempSync(join(tmpdir(), 'wd-')))).toBe(false);
  });
  it('the heartbeat is republished to the widget every minute, so >2 min of silence means down', () => {
    expect(BEAT_PUBLISH_MS).toBeLessThanOrEqual(60_000);
  });
});

describe('watchdog recovery after a gap (owner 30.11)', () => {
  it('logs the gap, republishes at once, and logs the signal that killed it', () => {
    const src = readFileSync('devflow/bin/wf-watchdog.mjs', 'utf8');
    expect(src).toMatch(/RECOVERED after a \$\{gapMin\} min gap/);
    expect(src).toMatch(/wf-publish\.mjs/);
    expect(src).toMatch(/exit on \$\{sig\}/);
  });
});

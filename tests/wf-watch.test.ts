/** Change-only watcher: silent while nothing changes, one line when something does (owner 29.11). */
import { describe, expect, it } from 'vitest';
// @ts-expect-error untyped ESM
import { signal } from '../devflow/bin/wf-watch.mjs';

const state = (doing: boolean) => ({
  task: { id: 'T' },
  items: [{ id: 'a', status: doing ? 'doing' : 'todo' }],
});
const MIN = 60_000;

describe('wf-watch signal', () => {
  it('says nothing on the first look and while nothing changes', () => {
    let r = signal(null, 0, { state: state(true), alive: true });
    expect(r.line).toBeNull();
    r = signal(r.next, MIN, { state: state(true), alive: true });
    expect(r.line).toBeNull();
    // owner 30.11 (IDLE-WORK): open work untouched for 2 minutes is nagged, so silence ends at the 2 minute look
    r = signal(r.next, 2 * MIN, { state: state(true), alive: true });
    expect(r.line).toMatch(/^IDLE-WORK/);
    r = signal(r.next, 3 * MIN, { state: state(true), alive: true });
    expect(r.line).toBeNull();
  });
  it('reports a change once, then is silent again', () => {
    const a = signal(null, 0, { state: state(true), alive: true });
    const b = signal(a.next, MIN, { state: state(false), alive: true });
    expect(b.line).toMatch(/^CHANGED/);
    expect(signal(b.next, 1.5 * MIN, { state: state(false), alive: true }).line).toBeNull();
  });
  it('nudges once for open work with nothing in progress, a dead daemon, and a long stall', () => {
    const a = signal(null, 0, { state: state(false), alive: true });
    const b = signal(a.next, 3 * MIN, { state: state(false), alive: true });
    // owner 30.11: the IDLE-WORK nag (every 2 min) now covers open work with nothing in progress too
    expect(b.line).toMatch(/^IDLE-WORK the next item/);
    // the one-time NO-DOING line follows in the gap between two nags, then silence until the next nag
    const nd = signal(b.next, 4 * MIN, { state: state(false), alive: true });
    expect(nd.line).toMatch(/^NO-DOING/);
    expect(signal(nd.next, 4.5 * MIN, { state: state(false), alive: true }).line).toBeNull();
    const first = signal(null, 0, { state: state(true), alive: true });
    const d = signal(first.next, MIN, { state: state(true), alive: false });
    expect(d.line).toMatch(/^WATCHDOG-DEAD/);
    const seen = signal(null, 0, { state: state(true), alive: true }).next;
    // between two IDLE-WORK nags the long STALL line still fires once
    const c = signal({ ...seen, said: { idleAt: 10.5 * MIN } }, 11 * MIN, {
      state: state(true),
      alive: true,
    });
    expect(c.line).toMatch(/^STALL/);
  });
});

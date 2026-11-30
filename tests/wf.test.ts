/**
 * SPO-639 (WF-A): `wf` core + CLI. Contracts: done needs evidence, journal never holds text/evidence,
 * status stays ≤12 lines, stall hints change of approach (never stop).
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFile, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error — plain .mjs without type declarations
import {
  emptyState,
  approvalBlocking,
  nextItem,
  qaHoldingLine,
  progress,
  reduce,
  renderStatus,
  STALL_AFTER,
  toJournalEntry,
  validateEvent,
  categoryMismatch,
} from '../scripts/lib/wf-core.mjs';
// @ts-expect-error — plain .mjs without type declarations
import { run } from '../scripts/wf.mjs';
// @ts-expect-error — plain .mjs without type declarations
import { decideStop as realDecideStop, FRESH_MS } from '../scripts/lib/wf-stop.mjs';

const withWatchdog = (f: (a: never) => unknown) => (a: { state?: object }) =>
  f({ ...a, state: a.state && { watchdog: { trigger: 't' }, ...a.state } } as never) as {
    block: boolean;
    reason: string;
  };
const decideStop = withWatchdog(realDecideStop as never);

const T = 1_000;
const started = () => reduce(emptyState(), { type: 'start', ts: T, task: 'SPO-1', title: 'x' });
const withItems = () =>
  ['a', 'b', 'c'].reduce(
    (s, id) => reduce(s, { type: 'add', ts: T, item: id, kind: 'ac', text: `secret ${id}` }),
    started(),
  );

describe('wf-core', () => {
  it('rejects done without evidence', () => {
    expect(() => reduce(withItems(), { type: 'done', ts: T, item: 'a', evidence: '  ' })).toThrow(
      /evidence/,
    );
    expect(() => validateEvent({ type: 'done', ts: T, item: 'a' })).toThrow(/evidence/);
  });

  it('computes progress and rounds', () => {
    let s = withItems();
    s = reduce(s, { type: 'done', ts: T, item: 'a', evidence: 'vitest' });
    expect(progress(s)).toEqual({ done: 1, total: 3, pct: 33, left: 67 });
    expect(progress(emptyState())).toEqual({ done: 0, total: 0, pct: 0, left: 0 });
  });

  it('does not mutate the input state', () => {
    const s = withItems();
    const copy = JSON.stringify(s);
    reduce(s, { type: 'doing', ts: T, item: 'a' });
    expect(JSON.stringify(s)).toBe(copy);
  });

  it('block does not touch other items and unblock restores todo', () => {
    let s = withItems();
    s = reduce(s, { type: 'block', ts: T, item: 'b', needs: 'design' });
    expect(s.items.map((i: { status: string }) => i.status)).toEqual(['todo', 'blocked', 'todo']);
    s = reduce(s, { type: 'unblock', ts: T, item: 'b' });
    expect(s.items[1].status).toBe('todo');
  });

  it('skip needs a reason, keeps it, and counts as done only when marked not needed (owner 28.11: skipped but wanted stays yellow)', () => {
    const s = withItems();
    expect(() => reduce(s, { type: 'skip', ts: T, item: 'a' })).toThrow(/reason/);
    const k = reduce(s, { type: 'skip', ts: T, item: 'a', reason: 'out of scope' });
    expect(k.items[0]).toMatchObject({ status: 'skipped', reason: 'out of scope' });
    expect(progress(k).done).toBe(0);
    const na = reduce(s, { type: 'skip', ts: T, item: 'a', reason: 'superseded', na: true });
    expect(progress(na).done).toBe(1);
    expect(progress(reduce(k, { type: 'na', ts: T, item: 'a' })).done).toBe(1);
  });

  it('also parks the current task and switch brings it back; nothing is lost', () => {
    let s = withItems();
    s = reduce(s, { type: 'also', ts: T, task: 'SPO-2', title: 'second' });
    expect(s.task.id).toBe('SPO-2');
    expect(s.items).toHaveLength(0);
    expect(s.parked.map((p: { task: { id: string } }) => p.task.id)).toEqual(['SPO-1']);
    expect(() => reduce(s, { type: 'also', ts: T, task: 'SPO-1' })).toThrow(/exists/);
    s = reduce(s, { type: 'switch', ts: T, task: 'SPO-1' });
    expect(s.task.id).toBe('SPO-1');
    expect(s.items).toHaveLength(3);
    expect(s.parked.map((p: { task: { id: string } }) => p.task.id)).toEqual(['SPO-2']);
    expect(() => reduce(s, { type: 'switch', ts: T, task: 'NOPE' })).toThrow(/no parked/);
  });

  it('rejects unknown items, duplicates and bad categories', () => {
    expect(() => reduce(withItems(), { type: 'doing', ts: T, item: 'zzz' })).toThrow(
      /unknown item/,
    );
    expect(() => reduce(withItems(), { type: 'add', ts: T, item: 'a', kind: 'ac' })).toThrow(
      /exists/,
    );
    expect(() => validateEvent({ type: 'block', ts: T, item: 'a', needs: 'nope' })).toThrow(
      /category/,
    );
    expect(() => validateEvent({ type: 'add', ts: T, item: 'a', kind: 'weird' })).toThrow(/kind/);
  });

  it('status is ≤12 lines, deterministic and lists the owner queue', () => {
    let s = withItems();
    s = reduce(s, { type: 'doing', ts: T, item: 'a' });
    s = reduce(s, { type: 'block', ts: T, item: 'b', needs: 'cpd' });
    const out = renderStatus(s);
    expect(out.split('\n').length).toBeLessThanOrEqual(12);
    expect(out).toContain('чекає на мене (1): b[cpd]');
    expect(out).toContain('в роботі:    a');
    expect(renderStatus(s)).toBe(out);
  });

  it('stall hints to change approach, not to stop', () => {
    let s = withItems();
    for (let i = 0; i < STALL_AFTER; i += 1) s = reduce(s, { type: 'heartbeat', ts: T });
    const out = renderStatus(s);
    expect(out).toMatch(/змінити підхід/);
    expect(out).not.toMatch(/зупин(ити|ись)\s*$/m);
    s = reduce(s, { type: 'done', ts: T, item: 'a', evidence: 'x' });
    expect(s.stall).toBe(0);
  });

  it('journal entries carry no free text and no evidence', () => {
    const e = toJournalEntry({
      type: 'done',
      ts: T,
      item: 'a',
      evidence: 'secret',
      text: 'secret',
      reason: 'secret',
    });
    expect(Object.keys(e).sort()).toEqual(['item', 'ts', 'type']);
  });
});

describe('wf CLI', () => {
  it('start → add → doing → done → status, journal without PII', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-'));
    const go = (...a: string[]) => run(a, { dir, now: T });
    expect(go('start', 'SPO-9', 'demo').code).toBe(0);
    expect(go('add', 'a1', '--kind', 'ac', '--text', 'secret text').code).toBe(0);
    expect(go('doing', 'a1').code).toBe(0);
    const rejected = go('done', 'a1');
    expect(rejected.code).toBe(2);
    const ok = go('done', 'a1', '--evidence', 'vitest run');
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('1/1 (100%)');
    const journal = readFileSync(join(dir, 'wf-events.jsonl'), 'utf8');
    expect(journal).not.toContain('secret');
    expect(journal).not.toContain('vitest run');
    // +1 event: wf auto-starts the next item after add (owner rule 28.11 "завжди щось in progress")
    expect(journal.trim().split('\n')).toHaveLength(5);
  });

  it('status without state is a clear message; unknown command is rejected', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-'));
    expect(run(['status'], { dir }).out).toMatch(/немає активної задачі/);
    expect(run(['nope'], { dir }).code).toBe(2);
    expect(run(['start'], { dir }).code).toBe(2);
  });
});

describe('wf hardening (verifier findings)', () => {
  const fresh = () => mkdtempSync(join(tmpdir(), 'wf-'));

  it('rejects ids that are not short identifiers (no free text in the journal)', () => {
    for (const bad of [' ', 'has space', 'x'.repeat(41), 'Іван Петренко']) {
      expect(() => validateEvent({ type: 'add', ts: T, item: bad, kind: 'ac' })).toThrow(/id/);
    }
    expect(() => validateEvent({ type: 'start', ts: T, task: 'a b' })).toThrow(/id/);
    expect(() => validateEvent({ type: 'add', ts: T, item: 'A.1-x_2', kind: 'ac' })).not.toThrow();
  });

  it('refuses invalid transitions', () => {
    let s = withItems();
    s = reduce(s, { type: 'done', ts: T, item: 'a', evidence: 'x' });
    expect(() => reduce(s, { type: 'doing', ts: T, item: 'a' })).toThrow(/transition/);
    expect(() => reduce(s, { type: 'unblock', ts: T, item: 'a' })).toThrow(/transition/);
    s = reduce(s, { type: 'block', ts: T, item: 'b', needs: 'cpd' });
    expect(() => reduce(s, { type: 'done', ts: T, item: 'b', evidence: 'x' })).toThrow(
      /transition/,
    );
    expect(() => reduce(withItems(), { type: 'unblock', ts: T, item: 'c' })).toThrow(/transition/);
  });

  it('corrupt or wrongly shaped state is a clean rejection, not a crash', () => {
    for (const body of ['{bad', 'null', '{"task":{"id":"T"},"items":"x"}', '{}']) {
      const dir = fresh();
      writeFileSync(join(dir, 'wf.json'), body);
      for (const argv of [['status'], ['add', 'X']]) {
        const r = run(argv, { dir, now: T });
        expect(r.code).toBe(2);
        expect(r.out).toMatch(/стан пошкоджено/);
      }
    }
  });

  it('start over an unfinished task needs --force', () => {
    const dir = fresh();
    run(['start', 'SPO-1'], { dir, now: T });
    run(['add', 'a'], { dir, now: T });
    expect(run(['start', 'SPO-2'], { dir, now: T }).code).toBe(2);
    expect(run(['start', 'SPO-2', '--force'], { dir, now: T }).code).toBe(0);
    expect(run(['start', 'SPO-3'], { dir, now: T }).code).toBe(0); // nothing open: fine
  });

  it('accepts values that start with dashes via --flag=value', () => {
    const dir = fresh();
    run(['start', 'S'], { dir, now: T });
    run(['add', 'a'], { dir, now: T });
    expect(run(['done', 'a', '--evidence=--abc'], { dir, now: T }).code).toBe(0);
  });

  it('writes the state atomically (no temp file left behind)', () => {
    const dir = fresh();
    run(['start', 'S'], { dir, now: T });
    expect(readdirSync(dir).sort()).toEqual(['wf-events.jsonl', 'wf.json']);
  });
});

describe('wf hardening, round 2', () => {
  const fresh = () => mkdtempSync(join(tmpdir(), 'wf-'));

  it('deeply invalid state files are rejected cleanly', () => {
    const bodies = [
      '{"task":{"id":"T"},"items":[null]}',
      '{"task":{"id":"T"},"items":[1,"x"]}',
      '{"task":{"id":"T"},"items":[{"id":"a","status":"weird"}]}',
      '{"task":{"id":"T"},"items":[],"stall":"zz"}',
    ];
    for (const body of bodies) {
      const dir = fresh();
      writeFileSync(join(dir, 'wf.json'), body);
      expect(run(['status'], { dir, now: T }).code).toBe(2);
      expect(run(['add', 'x'], { dir, now: T }).code).toBe(2);
    }
  });

  it('mutating commands need an active task and write nothing otherwise', () => {
    const dir = fresh();
    for (const argv of [['add', 'q'], ['heartbeat'], ['doing', 'q']]) {
      expect(run(argv, { dir, now: T }).code).toBe(2);
    }
    expect(readdirSync(dir)).toEqual([]);
  });

  it('flags without a value never become booleans in the state; --force may precede the id', () => {
    const dir = fresh();
    run(['start', 'S'], { dir, now: T });
    run(['add', 'a', '--text'], { dir, now: T });
    expect(JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8')).items[0].text).toBe('');
    run(['add', 'b'], { dir, now: T });
    expect(run(['start', '--force', 'OTHER'], { dir, now: T }).code).toBe(0);
  });

  it('parallel invocations lose no updates (state and journal agree)', async () => {
    const dir = fresh();
    run(['start', 'S'], { dir, now: T });
    const cli = join(__dirname, '..', 'scripts', 'wf.mjs');
    const exec = promisify(execFile);
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        exec('node', [cli, 'add', `i${i}`], { env: { ...process.env, WF_STATE_DIR: dir } }),
      ),
    );
    const items = JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8')).items;
    expect(items).toHaveLength(12);
    expect(readFileSync(join(dir, 'wf-events.jsonl'), 'utf8').trim().split('\n')).toHaveLength(14); // start + 12 adds + 1 auto-start
    expect(readdirSync(dir).sort()).toEqual(['wf-events.jsonl', 'wf.json']);
  }, 30000);

  it('stall hint says to change approach and never to stop', () => {
    let s = withItems();
    for (let i = 0; i < STALL_AFTER; i += 1) s = reduce(s, { type: 'heartbeat', ts: T });
    expect(renderStatus(s)).toContain('не зупинятись');
  });
});

describe('wf hardening, round 3', () => {
  it('rejects negative stall, duplicate ids, bad task id and blocked item without a category', () => {
    const bodies = [
      '{"task":{"id":"T"},"items":[],"stall":-5}',
      '{"task":{"id":"T"},"items":[{"id":"a","status":"todo"},{"id":"a","status":"todo"}]}',
      '{"task":{"id":"bad id"},"items":[]}',
      '{"task":{"id":"T"},"items":[{"id":"a","status":"blocked"}]}',
    ];
    for (const body of bodies) {
      const dir = mkdtempSync(join(tmpdir(), 'wf-'));
      writeFileSync(join(dir, 'wf.json'), body);
      expect(run(['status'], { dir, now: T }).code).toBe(2);
    }
  });
});

describe('wf verify gate (SPO-642, D+)', () => {
  it('an item added with --verify closes only with a PASS verdict file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-'));
    const file = (name: string, body: unknown) => {
      const f = join(dir, name);
      writeFileSync(f, JSON.stringify(body));
      return f;
    };
    run(['start', 'S'], { dir, now: T });
    run(['add', 'a', '--verify'], { dir, now: T });
    expect(run(['done', 'a', '--evidence', 'x'], { dir, now: T }).code).toBe(2);
    const fail = file('f.json', { verdict: 'FAIL', verifiers: ['verify-ac'] });
    expect(run(['done', 'a', '--evidence', 'x', '--verdict', fail], { dir, now: T }).code).toBe(2);
    const empty = file('e.json', { verdict: 'PASS', verifiers: [] });
    expect(run(['done', 'a', '--evidence', 'x', '--verdict', empty], { dir, now: T }).code).toBe(2);
    const pass = file('p.json', { verdict: 'PASS', verifiers: ['verify-ac', 'verify-tests'] });
    expect(run(['done', 'a', '--evidence', 'x', '--verdict', pass], { dir, now: T }).code).toBe(0);
    expect(
      run(['done', 'a', '--evidence', 'x', '--verdict', '/nope.json'], { dir, now: T }).code,
    ).toBe(2);
  });

  it('items without --verify are unaffected', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-'));
    run(['start', 'S'], { dir, now: T });
    run(['add', 'a'], { dir, now: T });
    expect(run(['done', 'a', '--evidence', 'x'], { dir, now: T }).code).toBe(0);
  });
});

describe('wf stop hook decision (WF-C)', () => {
  const now = 10_000_000_000;
  const st = (items: { id: string; status: string }[]) => ({ task: { id: 'SPO-1' }, items });
  it('blocks while open items without blocker exist and names the next one', () => {
    const d = decideStop({
      state: st([
        { id: 'a', status: 'done' },
        { id: 'b', status: 'todo' },
      ]),
      mtimeMs: now,
      now,
    });
    expect(d.block).toBe(true);
    expect(d.reason).toContain('b');
  });
  it('prefers the item in progress as next', () => {
    const d = decideStop({
      state: st([
        { id: 'a', status: 'todo' },
        { id: 'b', status: 'doing' },
      ]),
      mtimeMs: now,
      now,
    });
    expect(d.reason).toContain('Далі: b');
  });
  it.each([
    [
      'nothing open',
      st([
        { id: 'a', status: 'done' },
        { id: 'b', status: 'blocked' },
      ]),
    ],
    ['no task', { task: null, items: [] }],
  ])('lets the turn end: %s', (_n, state) => {
    expect(decideStop({ state, mtimeMs: now, now }).block).toBe(false);
  });
  it('blocks on a tool-liftable (access) or reason-less blocker, lets a justified one end the turn', () => {
    const mk = (extra: object) =>
      st([{ id: 'a', status: 'blocked', ...extra } as { id: string; status: string }]);
    const d = decideStop({ state: mk({ needs: 'access', reason: 'x' }), mtimeMs: now, now });
    expect(d.block).toBe(true);
    expect(d.reason).toContain('wf unblock a');
    expect(decideStop({ state: mk({ needs: 'legal', reason: '' }), mtimeMs: now, now }).block).toBe(
      true,
    );
    expect(
      decideStop({ state: mk({ needs: 'legal', reason: 'потрібен юрист' }), mtimeMs: now, now })
        .block,
    ).toBe(false);
  });
  it('never traps: stop_hook_active, stale state, missing state', () => {
    const open = st([{ id: 'a', status: 'todo' }]);
    expect(
      decideStop({ input: { stop_hook_active: true }, state: open, mtimeMs: now, now }).block,
    ).toBe(false);
    expect(decideStop({ state: open, mtimeMs: now - FRESH_MS - 1, now }).block).toBe(false);
    expect(decideStop({ state: undefined, now }).block).toBe(false);
  });
});

describe('wf verify gate, mutation-survivor guards', () => {
  const setup = () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-'));
    run(['start', 'S'], { dir, now: T });
    run(['add', '--verify', 'a'], { dir, now: T }); // flag BEFORE the id must not swallow it
    return dir;
  };

  it('--verify before the id still adds the item with the gate on', () => {
    const dir = setup();
    const state = JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8'));
    expect(state.items.map((i: { id: string; verify?: boolean }) => [i.id, i.verify])).toEqual([
      ['a', true],
    ]);
  });

  it.each([
    ['missing file', () => '/definitely/not/here.json'],
    [
      'broken JSON',
      (dir: string) => {
        const f = join(dir, 'broken.json');
        writeFileSync(f, '{nope');
        return f;
      },
    ],
  ])('open verify item stays open with %s (not an invalid-transition fluke)', (_n, make) => {
    const dir = setup();
    const r = run(['done', 'a', '--evidence', 'x', '--verdict', make(dir)], { dir, now: T });
    expect(r.code).toBe(2);
    expect(r.out).toMatch(/PASS/);
    const state = JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8'));
    // stays open (not done); the auto-start rule has already moved it to doing
    expect(state.items[0].status).toBe('doing');
  });

  it('state with a non-boolean verify flag is rejected', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-'));
    writeFileSync(
      join(dir, 'wf.json'),
      '{"task":{"id":"T"},"items":[{"id":"a","status":"todo","verify":"x"}]}',
    );
    expect(run(['status'], { dir, now: T }).code).toBe(2);
  });
});

describe('wf report (SPO-643)', () => {
  it('renders checklist, progress and the owner queue for the Linear comment', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-'));
    run(['start', 'S'], { dir, now: T });
    run(['add', 'a', '--text', 'first'], { dir, now: T });
    run(['add', 'b'], { dir, now: T });
    run(['done', 'a', '--evidence', 'x'], { dir, now: T });
    run(['block', 'b', '--needs', 'cpd', '--reason', 'push'], { dir, now: T });
    const r = run(['report', '--at', '02:15'], { dir, now: T });
    expect(r.code).toBe(0);
    expect(r.out).toContain('**Прогрес 02:15 · 1/2 (50%) · лишилось 50%**');
    expect(r.out).toContain('- [x] a first');
    expect(r.out).toContain('- [ ] b — _чекає на мене: cpd_');
    expect(r.out).toContain('**Чекає на мене (1):** b [cpd] push');
  });
  it('is rejected without an active task', () => {
    expect(run(['report'], { dir: mkdtempSync(join(tmpdir(), 'wf-')) }).code).toBe(2);
  });
});

describe('progress ignores waiting locked (bud) items', () => {
  it('a locked todo is not counted while other work is open; it counts once it unlocks', () => {
    const mk = (id: string, status: string, locked = false) => ({
      id,
      text: id,
      kind: 'step',
      status,
      ...(locked ? { locked: true } : {}),
    });
    const unlocked = { items: [mk('a', 'done'), mk('L.1', 'todo', true)] };
    expect(progress(unlocked as never)).toMatchObject({ done: 1, total: 2, pct: 50 });
    const open = { items: [mk('a', 'doing'), mk('L.1', 'todo', true)] };
    expect(progress(open as never)).toMatchObject({ done: 0, total: 1, pct: 0 });
  });
});

describe('irreversible blockers must name an irreversible action', () => {
  it('rejects a pause as an irreversible reason and accepts a deploy', () => {
    const st = {
      task: { id: 'T', title: 't', ts: 1 },
      items: [{ id: 'a', text: 'a', kind: 'step', status: 'todo' }],
      stall: 0,
      parked: [],
    };
    expect(() =>
      reduce(
        st as never,
        {
          type: 'block',
          ts: 2,
          item: 'a',
          needs: 'irreversible',
          reason: 'owner paused tests',
        } as never,
      ),
    ).toThrow(/irreversible is only for/);
    const ok = reduce(
      st as never,
      {
        type: 'block',
        ts: 2,
        item: 'a',
        needs: 'irreversible',
        reason: 'needs push to prod',
      } as never,
    ) as { items: { status: string }[] };
    expect(ok.items[0].status).toBe('blocked');
  });
});

describe('reopen marks a finished step whose proof no longer covers the code as outdated', () => {
  it('keeps it done but outdated (re-runnable, never blocked), keeps the old proof as was, needs a reason', () => {
    const st = {
      task: { id: 'T', title: 't', ts: 1 },
      items: [
        {
          id: 'a',
          text: 'a',
          kind: 'step',
          status: 'done',
          stage: 'CI',
          evidence: 'CI run 1',
          doneAt: 5,
        },
      ],
      stall: 0,
      parked: [],
    };
    expect(() => reduce(st as never, { type: 'reopen', ts: 9, item: 'a' } as never)).toThrow(
      /reason/,
    );
    const out = reduce(
      st as never,
      { type: 'reopen', ts: 9, item: 'a', reason: 'HEAD not pushed' } as never,
    ) as {
      items: { status: string; outdated: boolean; was: string }[];
    };
    // owner 29.11: "воно не має бути blocked ... воно має бути outdated"
    expect(out.items[0]).toMatchObject({ status: 'done', outdated: true, was: 'CI run 1' });
  });
});

describe('reverify flags a finished dev item, its live QA and Design QA at once (owner 29.11)', () => {
  const base = () => ({
    task: { id: 'T', title: 't', ts: 1 },
    items: [
      {
        id: 'D.1',
        text: 'dev',
        kind: 'step',
        status: 'done',
        stage: 'Development',
        evidence: 'e1',
        doneAt: 5,
      },
      {
        id: 'qa.D.1',
        text: 'qa',
        kind: 'step',
        status: 'done',
        stage: 'Development QA',
        qaOf: 'D.1',
        evidence: 'screenshots',
        doneAt: 6,
      },
      {
        id: 'dq.D.1',
        text: 'dq',
        kind: 'step',
        status: 'done',
        stage: 'Design QA',
        qaOf: 'D.1',
        qaKind: 'design',
        evidence: 'pixel diff',
        doneAt: 4,
      },
      {
        id: 'design-qa.1',
        text: 'generic design qa',
        kind: 'step',
        status: 'done',
        stage: 'Design QA',
        evidence: 'pixel diff',
        doneAt: 4,
      },
      {
        id: 'D.2',
        text: 'other',
        kind: 'step',
        status: 'done',
        stage: 'Development',
        evidence: 'e2',
        doneAt: 7,
      },
    ],
    stall: 0,
    parked: [],
    lastAdd: 7,
  });
  it('flags the group, leaves unrelated dev items alone, and refuses what is not done', () => {
    const out = reduce(base() as never, { type: 'reverify', ts: 20, item: 'D.1' } as never) as {
      items: { id: string; status: string; reverify?: boolean }[];
    };
    const flagged = out.items.filter((i) => i.reverify).map((i) => i.id);
    expect(flagged.sort()).toEqual(['D.1', 'dq.D.1', 'qa.D.1']);
    expect(out.items.every((i) => i.status === 'done')).toBe(true);
    const todo = base();
    todo.items[0].status = 'todo';
    expect(() =>
      reduce(todo as never, { type: 'reverify', ts: 20, item: 'D.1' } as never),
    ).toThrow();
  });
  it('done clears the flag and a re-verified dev item does not make downstream proofs outdated', () => {
    let st = reduce(base() as never, { type: 'reverify', ts: 20, item: 'D.1' } as never) as never;
    st = reduce(st, {
      type: 'done',
      ts: 30,
      item: 'D.1',
      evidence: 'verified again',
    } as never) as never;
    const out = st as { lastAdd: number; items: { id: string; reverify?: boolean }[] };
    expect(out.items.find((i) => i.id === 'D.1')?.reverify).toBeUndefined();
    expect(out.items.find((i) => i.id === 'qa.D.1')?.reverify).toBe(true);
    expect(out.lastAdd).toBe(7);
  });
  it('progress does not count flagged steps and nextItem runs dev, then its QA, then Design QA', () => {
    const st = reduce(base() as never, { type: 'reverify', ts: 20, item: 'D.1' } as never) as never;
    expect(progress(st).pct).toBeLessThan(100);
    expect(progress(st).done).toBe(progress(base() as never).done - 3);
    const order: string[] = [];
    let cur = st;
    for (let k = 0; k < 3; k++) {
      const n = nextItem(cur) as { id: string };
      order.push(n.id);
      cur = reduce(cur, {
        type: 'done',
        ts: 40 + k,
        item: n.id,
        evidence: 'again: screenshots of the live app, verifier PASS, no UI board',
      } as never) as never;
    }
    expect(order).toEqual(['D.1', 'qa.D.1', 'dq.D.1']);
  });
  it('the snapshot counts a re-verifying step as not done and marks it', async () => {
    // @ts-expect-error plain mjs module
    const { aboutOf } = await import('../devflow/bin/wf-snapshot.mjs');
    expect(
      aboutOf({ stage: 'Development', status: 'done', reverify: true, evidence: 'x' }, false),
    ).toMatch(/verified again/);
  });
});

describe('re-verification never waits behind new work (owner 29.11)', () => {
  it('nextItem returns the re-verifying step even while other development is still open', async () => {
    // @ts-expect-error plain mjs module
    const { reduce, nextItem, renderStatus } = await import('../devflow/core/wf-core.mjs');
    let st = { task: null, items: [], stall: 0 };
    const ev = (e: object) => (st = reduce(st, { ts: 1000, ...e }));
    ev({ type: 'start', task: 'T-1', title: 't' });
    ev({ type: 'add', item: 'A.1', kind: 'step', text: 'old work', stage: 'Development · Old' });
    ev({ type: 'add', item: 'A.2', kind: 'step', text: 'new work', stage: 'Development · New' });
    ev({ type: 'doing', item: 'A.1' });
    ev({ type: 'done', item: 'A.1', evidence: 'proof one' });
    ev({ type: 'reverify', item: 'A.1' });
    expect(nextItem(st)?.id).toBe('A.1');
    expect(renderStatus(st)).toMatch(/A\.1: re-verifying \d+ min/);
  });
});

describe('one task at a time: also/switch are refused while the active task is busy (owner 29.11)', () => {
  it('blocks also and switch while a step is in progress, queued or re-verifying; owner word lifts it', async () => {
    // @ts-expect-error plain mjs module
    const { reduce, taskSwitchBlockers } = await import('../devflow/core/wf-core.mjs');
    let st = { task: null, items: [], stall: 0 };
    const ev = (e: object) => (st = reduce(st, { ts: 1000, ...e }));
    ev({ type: 'start', task: 'T-1', title: 't' });
    ev({ type: 'add', item: 'A.1', kind: 'step', text: 'work', stage: 'Development · A' });
    ev({ type: 'doing', item: 'A.1' });
    expect(taskSwitchBlockers(st)[0]).toMatch(/in progress: A\.1/);
    expect(() => ev({ type: 'also', task: 'T-2', title: 'x' })).toThrow(/not finished/);
    expect(() => ev({ type: 'also', task: 'T-2', title: 'x', force: true })).toThrow(
      /not finished/,
    );
    ev({ type: 'also', task: 'T-2', title: 'x', force: true, ownerWord: 'switch now please' });
    expect(st.task.id).toBe('T-2');
  });

  it('allows also once nothing is in progress, queued or re-verifying', async () => {
    // @ts-expect-error plain mjs module
    const { reduce, taskSwitchBlockers } = await import('../devflow/core/wf-core.mjs');
    let st = { task: null, items: [], stall: 0 };
    const ev = (e: object) => (st = reduce(st, { ts: 1000, ...e }));
    ev({ type: 'start', task: 'T-1', title: 't' });
    expect(taskSwitchBlockers(st)).toEqual([]);
    ev({ type: 'also', task: 'T-2', title: 'x' });
    expect(st.task.id).toBe('T-2');
  });
});

describe('run progress counts the owner run and names what is up next (owner 29.11)', () => {
  it('counts open owner requests plus those finished in the last hour, skips QA, locked and old ones', async () => {
    // @ts-expect-error plain mjs module
    const { runOf } = await import('../devflow/bin/wf-snapshot.mjs');
    const now = 10_000_000;
    const item = (id: string, over: object) => ({
      id,
      text: `t ${id}`,
      kind: 'extra',
      status: 'todo',
      ...over,
    });
    const items = [
      item('R.1', { status: 'done', doneAt: now - 60_000 }),
      item('R.2', { status: 'done', doneAt: now - 2 * 3600_000 }),
      item('R.3', { status: 'doing' }),
      item('R.4', {}),
      item('qa.R.4', { qaOf: 'R.4' }),
      item('L.1', { locked: true }),
      { id: 'A.1', text: 'plain step', kind: 'step', status: 'todo' },
    ];
    expect(runOf(items, now)).toEqual({ done: 1, total: 3, up: 'R.4 t R.4' });
    expect(runOf([], now)).toEqual({ done: 0, total: 0, up: '' });
  });

  it('counts an R.n step whose text does not start with Owner request (R.191 Spike)', async () => {
    // @ts-expect-error plain mjs module
    const { runOf } = await import('../devflow/bin/wf-snapshot.mjs');
    const now = 10_000_000;
    const items = [
      {
        id: 'R.9',
        text: 'Spike: dynamic categories',
        kind: 'step',
        status: 'done',
        doneAt: now - 1000,
      },
      { id: 'A.1', text: 'plain step', kind: 'step', status: 'todo' },
    ];
    expect(runOf(items, now)).toEqual({ done: 1, total: 1, up: '' });
  });

  it('does not count a re-verifying item as done', async () => {
    // @ts-expect-error plain mjs module
    const { runOf } = await import('../devflow/bin/wf-snapshot.mjs');
    const now = 10_000_000;
    const items = [
      { id: 'R.1', text: 'a', kind: 'extra', status: 'done', doneAt: now - 1000, reverify: true },
      { id: 'R.2', text: 'b', kind: 'extra', status: 'done', doneAt: now - 1000 },
    ];
    expect(runOf(items, now)).toEqual({ done: 1, total: 2, up: '' });
  });
});

describe('wf recheck only re-proves what a local command can prove', () => {
  it('maps local gates and never CI or deploy steps', async () => {
    // @ts-expect-error plain mjs module
    const { GROUPS, CI_ONLY } = await import('../devflow/bin/wf-recheck.mjs');
    const proved = new Set((GROUPS as { ids: string[] }[]).flatMap((g) => g.ids));
    for (const id of ['gate.1', 'gate.2', 'gate.3', 'gate.11', 'gate.12', 'D', 'tests.1'])
      expect(proved.has(id)).toBe(true);
    for (const ci of ['gate.5', 'gate.7', 'gate.13', 'gate.18', 'ci.1', 'deploy-prod.1'])
      expect(proved.has(ci)).toBe(false);
    expect(CI_ONLY).toContain('gate.5');
  });

  it('LOCAL_PROOF holds only what a local command proves, so the watchdog never spins on CI/deploy', async () => {
    // @ts-expect-error plain mjs module
    const { LOCAL_PROOF } = await import('../devflow/bin/wf-recheck.mjs');
    for (const id of ['gate.1', 'gate.3', 'tests.1']) expect(LOCAL_PROOF.has(id)).toBe(true);
    for (const id of ['ci.1', 'deploy-test.1', 'deploy-prod.1', 'gate.5', 'gate.13', 'W5'])
      expect(LOCAL_PROOF.has(id)).toBe(false);
  });

  it('wf-recheck as the entry point does not deadlock on its own wf.mjs import (no snapshot -> recheck cycle)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rcycle-'));
    mkdirSync(join(dir, '.claude', 'state'), { recursive: true });
    writeFileSync(
      join(dir, '.claude', 'state', 'wf.json'),
      JSON.stringify({ version: 1, tasks: {}, items: [], events: [] }),
    );
    const r = spawnSync(process.execPath, ['devflow/bin/wf-recheck.mjs', '--only', 'nothing'], {
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
    });
    expect(r.stderr).not.toMatch(/unsettled top-level await/);
    expect(r.status).toBe(0);
  });

  it('never runs the full suite for CI or deploy steps that only a real cpd proves', async () => {
    // @ts-expect-error plain mjs module
    const { GROUPS } = await import('../devflow/bin/wf-recheck.mjs');
    const proved = new Set((GROUPS as { ids: string[] }[]).flatMap((g) => g.ids));
    for (const id of ['W2', 'W3', 'W10']) expect(proved.has(id)).toBe(false);
  });

  it('keys the cache on file content, so only a real change invalidates it', async () => {
    // @ts-expect-error plain mjs module
    const { manifestHash, changedPaths } = await import('../devflow/bin/wf-recheck.mjs');
    const a = { 'x.ts': '1', 'y.ts': '2' };
    expect(manifestHash(a)).toBe(manifestHash({ 'y.ts': '2', 'x.ts': '1' }));
    expect(manifestHash(a)).not.toBe(manifestHash({ ...a, 'y.ts': '3' }));
    expect(changedPaths(a, { 'x.ts': '1', 'y.ts': '3', 'z.ts': '9' }).sort()).toEqual([
      'y.ts',
      'z.ts',
    ]);
    expect(changedPaths(a, { 'x.ts': '1' })).toEqual(['y.ts']);
  });

  it('runs the whole suite when it cannot tell what changed, and only related tests otherwise', async () => {
    // @ts-expect-error plain mjs module
    const { vitestPlan } = await import('../devflow/bin/wf-recheck.mjs');
    expect(vitestPlan(null).cmd).toEqual(['npx', 'vitest', 'run', '--reporter=dot']);
    expect(vitestPlan(['docs/a.css']).cmd).not.toBeNull();
    expect(vitestPlan(['README.md']).cmd).toBeNull();
    expect(vitestPlan(['package.json']).scope).toMatch(/config changed/);
    const inc = vitestPlan(['devflow/core/wf-core.mjs', 'tests/wf.test.ts']);
    expect(inc.cmd.slice(0, 4)).toEqual(['npx', 'vitest', 'related', '--run']);
    expect(inc.cmd).toContain('devflow/core/wf-core.mjs');
    expect(inc.scanning).toBe(true);
  });
});

describe('watchdog stays while work is open and stops when every category is closed', () => {
  it('counts open work, ignoring locked, optional, blocked and finished items', async () => {
    // @ts-expect-error plain mjs module
    const { openWork, shouldRun } = await import('../devflow/bin/wf-watchdog.mjs');
    const mk = (items: object[]) => ({ task: { id: 'T' }, items });
    const done = { id: 'a', status: 'done', stage: 'Tests', evidence: 'x', doneAt: 1 };
    expect(openWork(mk([done, { id: 'b', status: 'doing' }]))).toBe(1);
    expect(openWork(mk([done, { id: 'c', status: 'todo', optional: true }]))).toBe(0);
    expect(openWork(mk([done, { id: 'd', status: 'blocked', needs: 'cpd' }]))).toBe(0);
    expect(shouldRun(mk([{ id: 'b', status: 'todo' }]))).toBe(true);
    expect(shouldRun(mk([done]))).toBe(false);
    expect(shouldRun(null)).toBe(false);
  });
});

describe('finished development makes the proofs downstream of it outdated', () => {
  it('a done Development item stales an earlier done Tests item', async () => {
    // @ts-expect-error plain mjs module
    const { staleItems, reduce } = await import('../devflow/core/wf-core.mjs');
    const base = {
      task: { id: 'T' },
      items: [
        { id: 'dev', status: 'doing', stage: 'Development' },
        { id: 't', status: 'done', stage: 'Tests', doneAt: 100, evidence: 'x' },
      ],
    };
    expect(staleItems(base)).toEqual([]);
    const next = reduce(base, { type: 'done', ts: 200, item: 'dev', evidence: 'ok' });
    expect(staleItems(next).map((i: { id: string }) => i.id)).toEqual(['t']);
  });
});

describe('no downstream proof is re-closed while development is open', () => {
  it('lists open development and refuses a downstream re-run behind it', async () => {
    // @ts-expect-error plain mjs module
    const { openDevelopment, reduce } = await import('../devflow/core/wf-core.mjs');
    const st = {
      task: { id: 'T' },
      items: [
        { id: 'dev', status: 'doing', stage: 'Development' },
        { id: 't', status: 'done', stage: 'Tests', doneAt: 1, evidence: 'x' },
      ],
    };
    expect(openDevelopment(st).map((i: { id: string }) => i.id)).toEqual(['dev']);
    expect(() => reduce(st, { type: 'done', ts: 5, item: 't', evidence: 'again' })).toThrow(
      /не закрита/,
    );
    const fin = reduce(st, { type: 'done', ts: 5, item: 'dev', evidence: 'ok' });
    expect(openDevelopment(fin)).toEqual([]);
    // and not before the live Development QA of that development gave PASS
    expect(() => reduce(fin, { type: 'done', ts: 9, item: 't', evidence: 'again' })).toThrow(
      /Development QA/,
    );
    expect(() =>
      reduce({ ...fin, qaPending: false }, { type: 'done', ts: 9, item: 't', evidence: 'again' }),
    ).not.toThrow();
  });
  it('requires a registered scheduled Watchdog before a turn may end', async () => {
    // @ts-expect-error plain mjs module
    const { decideStop } = await import('../devflow/core/wf-stop.mjs');
    const st = { task: { id: 'T' }, items: [{ id: 'a', status: 'todo', stage: 'Development' }] };
    const now = Date.now();
    expect(decideStop({ state: st, mtimeMs: now, now }).reason).toMatch(/Watchdog/);
    expect(
      decideStop({ state: { ...st, watchdog: { trigger: 'x' } }, mtimeMs: now, now }).reason,
    ).not.toMatch(/НЕМАЄ/);
  });
});

describe('widget marks the squares a running recheck is proving', () => {
  it('flags listed steps only while the marker is fresh and its process alive', async () => {
    // @ts-expect-error plain mjs module
    const { markRechecking } = await import('../devflow/bin/wf-snapshot.mjs');
    const mk = () => [{ blocks: [{ id: 'a' }, { id: 'b' }] }];
    const now = 1_000_000_000;
    const raw = JSON.stringify({ pid: 5, at: now - 1000, ids: ['a'] });
    const t = mk();
    expect(markRechecking(t, raw, now, () => true)).toBe(1);
    expect(t[0].blocks).toEqual([{ id: 'a', rechecking: true }, { id: 'b' }]);
    expect(markRechecking(mk(), raw, now, () => false)).toBe(0);
    expect(markRechecking(mk(), raw, now + 21 * 60000, () => true)).toBe(0);
    expect(markRechecking(mk(), 'not json', now, () => true)).toBe(0);
    expect(markRechecking(mk(), JSON.stringify({ pid: 0, at: 0, ids: [] }), now)).toBe(0);
  });
});

describe('Development QA is a category of its own, proven on the live app', () => {
  it('sits after Development (and Design QA) and before Tests, and is seeded into every task', async () => {
    // @ts-expect-error plain mjs module
    const { STAGE_CANON, guessStage } = await import('../devflow/core/wf-core.mjs');
    // @ts-expect-error plain mjs module
    const { PIPELINE_SEED } = await import('../devflow/bin/wf.mjs');
    // owner 29.11 06:49: Design QA needs the built feature, so it sits between Development and Development QA
    expect(STAGE_CANON.indexOf('Design QA')).toBe(STAGE_CANON.indexOf('Development') + 1);
    expect(STAGE_CANON.indexOf('Development QA')).toBe(STAGE_CANON.indexOf('Development') + 2);
    expect(STAGE_CANON.indexOf('Development QA')).toBeLessThan(STAGE_CANON.indexOf('Tests'));
    expect(guessStage({ id: 'dev-qa.2' })).toBe('Development QA');
    const ids = (PIPELINE_SEED as string[][])
      .filter((r) => r[1] === 'Development QA')
      .map((r) => r[0]);
    expect(ids).toEqual(['dev-qa.1', 'dev-qa.2', 'dev-qa.3']);
  });
  it('refuses a proof without screenshots and a closing step without the verifier PASS', async () => {
    // @ts-expect-error plain mjs module
    const { reduce } = await import('../devflow/core/wf-core.mjs');
    const st = {
      task: { id: 'T' },
      items: [
        { id: 'dev-qa.1', status: 'doing', stage: 'Development QA' },
        { id: 'dev-qa.3', status: 'doing', stage: 'Development QA' },
      ],
    };
    const done = (item: string, evidence: string) => () =>
      reduce(st, { type: 'done', ts: 5, item, evidence });
    expect(done('dev-qa.1', 'tests are green')).toThrow(/live app/);
    expect(done('dev-qa.1', 'live run, screenshots shots/1.png vs design board')).not.toThrow();
    expect(done('dev-qa.3', 'screenshots ok')).toThrow(/verifier/);
    const fresh = {
      task: { id: 'T' },
      lastAdd: 5,
      qaPending: true,
      items: [
        {
          id: 'dev-qa.1',
          status: 'done',
          stage: 'Development QA',
          doneAt: 10,
          evidence: 'screenshots',
        },
        {
          id: 'dev-qa.2',
          status: 'done',
          stage: 'Development QA',
          doneAt: 10,
          evidence: 'screenshots',
        },
        { id: 'dev-qa.3', status: 'doing', stage: 'Development QA' },
      ],
    };
    const pass = 'verifier PASS, screenshots shots/2.png';
    const out = reduce(fresh, { type: 'done', ts: 20, item: 'dev-qa.3', evidence: pass });
    expect(out.qaPending).toBe(false);
    // later work never makes dev-qa.1/.2 outdated (owner 29.11: "як qa може бути outdated?"), so dev-qa.3 still passes
    const old = { ...fresh, lastAdd: 15 };
    expect(reduce(old, { type: 'done', ts: 20, item: 'dev-qa.3', evidence: pass }).qaPending).toBe(
      false,
    );
  });
});

describe('Development QA runs in cycles until PASS (owner 29.11)', () => {
  const qaState = () => {
    let s = withItems();
    s = reduce(s, { type: 'add', ts: T, item: 'dev-qa.1', kind: 'ac', text: 'live qa' });
    return reduce(s, { type: 'doing', ts: T, item: 'dev-qa.1', force: true });
  };
  it('a FAIL cycle keeps the item in progress with the defects; closing needs a later PASS cycle', () => {
    let s = qaState();
    s = reduce(s, {
      type: 'qacycle',
      ts: T,
      item: 'dev-qa.1',
      verdict: 'FAIL',
      text: 'widget froze during recheck',
    });
    const it = s.items.find((i: { id: string }) => i.id === 'dev-qa.1');
    expect(it.status).toBe('doing');
    expect(it.qaCycles).toHaveLength(1);
    expect(it.note).toMatch(/FAILED/);
    expect(() =>
      reduce(s, {
        type: 'done',
        ts: T,
        item: 'dev-qa.1',
        evidence: 'screenshots vs design board, verifier PASS',
        verdict: 'PASS',
      }),
    ).toThrow(/FAILED/);
    s = reduce(s, { type: 'qacycle', ts: T, item: 'dev-qa.1', verdict: 'PASS', text: '' });
    expect(s.items.find((i: { id: string }) => i.id === 'dev-qa.1').qaCycles).toHaveLength(2);
    const closed = reduce(s, {
      type: 'done',
      ts: T,
      item: 'dev-qa.1',
      evidence: 'screenshots vs design board, verifier PASS',
      verdict: 'PASS',
    });
    expect(closed.items.find((i: { id: string }) => i.id === 'dev-qa.1').status).toBe('done');
  });
  it('a FAIL cycle without defects, and cycles on non-QA items, are refused', () => {
    const s = qaState();
    expect(() =>
      reduce(s, { type: 'qacycle', ts: T, item: 'dev-qa.1', verdict: 'FAIL', text: '' }),
    ).toThrow(/defects/);
    expect(() =>
      reduce(s, { type: 'qacycle', ts: T, item: 'a', verdict: 'PASS', text: '' }),
    ).toThrow(/Development QA/);
  });
});

describe('design gate: no canvas work outside a wf Design item in progress (owner 29.11)', () => {
  // @ts-expect-error — plain .mjs without type declarations
  const load = () => import('../devflow/core/wf-design-gate.mjs');
  it('blocks a Design-type publish and canvas files without a doing Design item, allows other Artifact calls', async () => {
    const { designGate } = await load();
    const state = reduce(started(), {
      type: 'add',
      ts: T,
      item: 'des.1',
      kind: 'ac',
      text: 'a design',
    });
    const call = {
      tool: 'Artifact',
      input: { type_url: 'https://claude.ai/artifact/QKN21svewxgyPb6SYRqWnd' },
      state,
    };
    expect(designGate(call).block).toBe(true);
    expect(
      designGate({
        ...call,
        input: { file_path: '/x/project/Main.dc.html', files: ['/x/project/canvas.json'] },
      }).block,
    ).toBe(true);
    expect(designGate({ ...call, input: { action: 'list' } }).block).toBe(false);
    expect(designGate({ tool: 'Bash', input: {}, state }).block).toBe(false);
    expect(designGate({ ...call, input: { file_path: '/x/page.html' } }).block).toBe(false);
  });
});

describe('skipping a development item drops its never-run QA square (owner 29.11)', () => {
  it('removes qa.<id> of a skipped item, keeps QA of others', () => {
    let s = withItems();
    s = reduce(s, { type: 'qapolicy', ts: T, since: 0 });
    const had = s.items.filter((i: { qaOf?: string }) => i.qaOf === 'b').length;
    expect(had).toBe(1);
    s = reduce(s, { type: 'skip', ts: T, item: 'b', reason: 'merged into c' });
    expect(s.items.some((i: { qaOf?: string }) => i.qaOf === 'b')).toBe(false);
    expect(s.items.some((i: { qaOf?: string }) => i.qaOf === 'c')).toBe(true);
  });
});

describe('plain Development category cannot exist (owner 29.11, R.160)', () => {
  it('a bare add joins the latest feature, or General; restage to plain Development is refused', () => {
    let s = reduce(withItems(), {
      type: 'add',
      ts: T,
      item: 'f1',
      kind: 'step',
      text: 'x',
      stage: 'Development · Alpha',
    });
    s = reduce(s, {
      type: 'add',
      ts: T,
      item: 'f2',
      kind: 'step',
      text: 'y',
      stage: 'Development',
    });
    s = reduce(s, { type: 'add', ts: T, item: 'f3', kind: 'step', text: 'z' });
    const st = (id: string) => s.items.find((i: { id: string }) => i.id === id).stage;
    expect(st('f2')).toBe('Development · Alpha');
    expect(st('f3')).toBe('Development · Alpha');
    expect(() => reduce(s, { type: 'restage', ts: T, item: 'f2', stage: 'Development' })).toThrow(
      /plain Development/,
    );
  });
});

describe('plain Development stays impossible on unlock and odd spellings (R.160 verifier)', () => {
  it('unlock of a legacy Later item lands in a feature; empty/lowercase restage refused', () => {
    let s = reduce(withItems(), {
      type: 'add',
      ts: T,
      item: 'g1',
      kind: 'step',
      text: 'x',
      stage: 'Development · Alpha',
    });
    s = reduce(s, {
      type: 'add',
      ts: T,
      item: 'g2',
      kind: 'step',
      text: 'y',
      locked: true,
      ownerWord: 'bud',
      stage: 'Development · Later',
    });
    s = reduce(s, { type: 'unlock', ts: T, item: 'g2', ownerWord: 'open it now' });
    expect(s.items.find((i: { id: string }) => i.id === 'g2').stage).toBe('Development · Alpha');
    for (const st of ['', 'development', ' Development '])
      expect(() => reduce(s, { type: 'restage', ts: T, item: 'g1', stage: st })).toThrow(
        /plain Development/,
      );
  });
});

describe('requires-approval square blocks the whole feature (owner 29.11, R.159)', () => {
  it('blocks next/start of the feature items, QA included, until the owner approves', () => {
    const add = (s: unknown, item: string, stage: string) =>
      reduce(s, { type: 'add', ts: T, item, kind: 'step', text: item, stage });
    let s = add(withItems(), 'a1', 'Development · Alpha');
    s = add(s, 'a2', 'Development · Alpha');
    s = add(s, 'b1', 'Development · Beta');
    s = reduce(s, { type: 'needapproval', ts: T, item: 'a1', reason: 'design not approved' });
    expect(() => reduce(s, { type: 'doing', ts: T, item: 'a2' })).toThrow(
      /requires the owner's approval/,
    );
    expect(
      approvalBlocking(
        s,
        s.items.find((i: { id: string }) => i.id === 'a2'),
      )?.id,
    ).toBe('a1');
    // owner 30.11: "when we have something for approval, all work stops categorically": other features wait too
    expect(
      approvalBlocking(
        s,
        s.items.find((i: { id: string }) => i.id === 'b1'),
      )?.id,
    ).toBe('a1');
    expect(() => reduce(s, { type: 'doing', ts: T, item: 'b1' })).toThrow(/ALL work stops/);
    expect(nextItem(s)?.id).not.toBe('a2');
    expect(nextItem(s)?.id).not.toBe('b1');
    // the pending item itself is not blocked by its own approval
    expect(
      approvalBlocking(
        s,
        s.items.find((i: { id: string }) => i.id === 'a1'),
      ),
    ).toBeNull();
    expect(() => reduce(s, { type: 'approve', ts: T, item: 'a1' })).toThrow(/owner's own words/);
    s = reduce(s, { type: 'approve', ts: T, item: 'a1', ownerWord: 'затверджую дизайн' });
    expect(
      approvalBlocking(
        s,
        s.items.find((i: { id: string }) => i.id === 'a2'),
      ),
    ).toBeNull();
  });
});

describe('approval block stays inside its feature (R.159 verifier)', () => {
  it('QA of a blocked feature does not hold the line for other features; empty reason defaults', () => {
    const add = (s: unknown, item: string, stage: string) =>
      reduce(s, { type: 'add', ts: T, item, kind: 'step', text: item, stage });
    let s = reduce(withItems(), { type: 'qapolicy', ts: T, since: 0 });
    s = add(s, 'a1', 'Development · Alpha');
    s = add(s, 'a2', 'Development · Alpha');
    s = add(s, 'b1', 'Development · Beta');
    s = reduce(s, { type: 'doing', ts: T, item: 'a1', force: true, ownerWord: 'owner order test' });
    s = reduce(s, { type: 'done', ts: T, item: 'a1', evidence: 'x' });
    s = reduce(s, { type: 'needapproval', ts: T, item: 'a2', reason: '  ' });
    expect(s.items.find((i: { id: string }) => i.id === 'a2').needsApproval.reason).toMatch(
      /not approved/,
    );
    expect(qaHoldingLine(s).some((q: { qaOf: string }) => q.qaOf === 'a1')).toBe(false);
  });
});

describe('a design closed without owner approval blocks its feature (R.158)', () => {
  it('auto-flags, links via feature, approval releases', () => {
    let s = reduce(withItems(), {
      type: 'add',
      ts: T,
      item: 'd1',
      kind: 'step',
      text: 'design',
      stage: 'Design',
      feature: 'Alpha',
    });
    s = reduce(s, {
      type: 'add',
      ts: T,
      item: 'x1',
      kind: 'step',
      text: 'dev',
      stage: 'Development · Alpha',
    });
    s = reduce(s, { type: 'doing', ts: T, item: 'd1', force: true, ownerWord: 'owner order test' });
    s = reduce(s, { type: 'done', ts: T, item: 'd1', evidence: 'canvas board drawn' });
    const get = (id: string) => s.items.find((i: { id: string }) => i.id === id);
    expect(get('d1').needsApproval).toBeTruthy();
    expect(approvalBlocking(s, get('x1'))?.id).toBe('d1');
    expect(nextItem(s)?.id).not.toBe('x1');
    s = reduce(s, { type: 'approve', ts: T, item: 'd1', ownerWord: 'дизайн ок, затверджую' });
    expect(approvalBlocking(s, get('x1'))).toBeNull();
  });
  it('evidence naming the owner approval does not flag', () => {
    let s = reduce(withItems(), {
      type: 'add',
      ts: T,
      item: 'd2',
      kind: 'step',
      text: 'design',
      stage: 'Design',
    });
    s = reduce(s, { type: 'doing', ts: T, item: 'd2', force: true, ownerWord: 'owner order test' });
    s = reduce(s, {
      type: 'done',
      ts: T,
      item: 'd2',
      evidence: 'owner approved the board in chat',
    });
    expect(s.items.find((i: { id: string }) => i.id === 'd2').needsApproval).toBeUndefined();
  });
});

describe('category must match the item text (owner 30.11)', () => {
  it.each([
    ['Spike', 'Spike'],
    ['Risk', 'Risk'],
    ['Plan', 'Plan'],
    ['Tests', 'Tests'],
    ['Legal', 'Legal'],
  ])('a "%s:" text is refused in a Development feature and accepted in %s', (label, stage) => {
    expect(categoryMismatch(`${label}: x`, 'Development · Probe')).toEqual({
      want: stage,
      have: 'Development · Probe',
    });
    expect(categoryMismatch(`${label}: x`, stage)).toBeNull();
    expect(categoryMismatch(`${label}: x`, 'Later')).toBeNull();
  });
  it('categoryMismatch: a "Design:" text is only valid in Design; Later is exempt', () => {
    expect(categoryMismatch('Design: widget modes', 'Development · Widget modes')).toEqual({
      want: 'Design',
      have: 'Development · Widget modes',
    });
    expect(categoryMismatch('Design: widget modes', 'Design')).toBeNull();
    expect(categoryMismatch('Design: cluster view', 'Later')).toBeNull();
    expect(categoryMismatch('Build the toggle', 'Development · X')).toBeNull();
  });
  it('add refuses a Design text filed in Development; restage refuses the same', () => {
    expect(() =>
      reduce(started(), {
        type: 'add',
        ts: T,
        item: 'z',
        kind: 'ac',
        stage: 'Development · Feat',
        text: 'Design: toggle',
      }),
    ).toThrow(/text says «Design»/);
    let s = reduce(started(), {
      type: 'add',
      ts: T,
      item: 'z',
      kind: 'ac',
      stage: 'Design',
      text: 'Design: toggle',
    });
    expect(s.items.find((i) => i.id === 'z')?.stage).toBe('Design');
    s = reduce(s, { type: 'restage', ts: T, item: 'z', stage: 'Design' });
    expect(() =>
      reduce(s, { type: 'restage', ts: T, item: 'z', stage: 'Development · Feat' }),
    ).toThrow(/cannot be restaged/);
  });
});

describe('Paused state (R.182)', () => {
  const running = () => {
    const s = reduce(withItems(), { type: 'doing', ts: T, item: 'a' });
    return s;
  };
  it('pause keeps status doing and stores the question; resume clears it', () => {
    let s = reduce(running(), { type: 'pause', ts: T, item: 'a', reason: 'pick option A or B' });
    const it = s.items.find((i: { id: string }) => i.id === 'a');
    expect(it.status).toBe('doing');
    expect(it.paused.reason).toBe('pick option A or B');
    s = reduce(s, { type: 'resume', ts: T, item: 'a' });
    expect(s.items.find((i: { id: string }) => i.id === 'a').paused).toBeUndefined();
    expect(() => reduce(s, { type: 'resume', ts: T, item: 'a' })).toThrow(/not paused/);
  });
  it('only an item in progress can be paused; done clears the flag', () => {
    expect(() => reduce(withItems(), { type: 'pause', ts: T, item: 'b', reason: 'x' })).toThrow(
      /in progress/,
    );
    let s = reduce(running(), { type: 'pause', ts: T, item: 'a', reason: 'q' });
    s = reduce(s, { type: 'done', ts: T, item: 'a', evidence: 'proof' });
    expect(s.items.find((i: { id: string }) => i.id === 'a').paused).toBeUndefined();
  });
  it('stop hook lets the turn end while every item in progress is paused', () => {
    const base = running();
    const paused = reduce(base, { type: 'pause', ts: T, item: 'a', reason: 'q' });
    const d = decideStop({ state: paused, mtimeMs: Date.now(), now: Date.now() });
    expect(d.block).toBe(false);
    expect(d.reason).toContain('paused');
    const d2 = decideStop({ state: base, mtimeMs: Date.now(), now: Date.now() });
    expect(d2.block).toBe(true);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any -- untyped ESM wf state */
import { describe, expect, it } from 'vitest';
import { reduce } from '../devflow/core/wf-core.mjs';
import { autoNoteText } from '../devflow/bin/wf-watchdog.mjs';
import { nextItem } from '../devflow/core/wf-core.mjs';

const doing = (extra: object = {}) => ({
  task: { id: 'T', title: 't', ts: 1 },
  items: [{ id: 'a', text: 'a', kind: 'step', status: 'doing', stage: 'Development', ...extra }],
  stall: 0,
  parked: [],
});
const journal = [JSON.stringify({ type: 'done', ts: 1_700_000_000_000, item: 'x' })];

describe('automatic live note', () => {
  it('stays silent while the chat note is fresh', () => {
    const s: any = doing({ note: 'mine', noteAt: 1_700_000_100_000 });
    expect(autoNoteText(s, journal, 1_700_000_100_000 + 30_000)).toBeNull();
  });
  it('fills a stale note from the journal, keeps the chat text and does not touch noteAt or pct', () => {
    let s: any = doing({ note: 'mine', noteAt: 1_700_000_100_000, pct: 40 });
    const live = autoNoteText(s, journal, 1_700_000_300_000) as any;
    expect(live.text).toMatch(/^auto: last wf activity done x at .* UTC · mine$/);
    s = reduce(s, { type: 'note', ts: 5, item: 'a', text: live.text, auto: true } as never);
    expect(s.items[0]).toMatchObject({ noteAt: 1_700_000_100_000, pct: 40, autoNote: true });
    expect(autoNoteText(s, journal, 1_700_000_400_000)).toBeNull();
  });
  it('marks a card STALE when the chat has not reported for 10 minutes, and drops the mark on the next fresh state', () => {
    const s: any = doing({ note: 'mine', noteAt: 1_700_000_000_000, pct: 40 });
    const live = autoNoteText(s, journal, 1_700_000_000_000 + 12 * 60_000) as any;
    expect(live.text).toMatch(
      /^STALE 10m no chat update · auto: last wf activity done x at .* UTC · mine$/,
    );
    const again = reduce(s, {
      type: 'note',
      ts: 5,
      item: 'a',
      text: live.text,
      auto: true,
    } as never);
    expect(autoNoteText(again, journal, 1_700_000_000_000 + 14 * 60_000)).toBeNull();
    const later = autoNoteText(again, journal, 1_700_000_000_000 + 16 * 60_000) as any;
    expect(later.text).toMatch(/^STALE 15m no chat update · /);
  });
  it('na works straight from a todo or doing item', () => {
    const s: any = {
      ...doing(),
      items: [{ id: 'a', text: 'a', kind: 'step', status: 'todo', stage: 'Development' }],
    };
    const r: any = reduce(s, { type: 'na', ts: 5, item: 'a', reason: 'no UI' } as never);
    expect(r.items[0]).toMatchObject({ status: 'skipped', na: true, skipReason: 'no UI' });
  });
  it('a manual note clears the automatic flag', () => {
    let s: any = doing({ note: 'x', autoNote: true, noteAt: 1 });
    s = reduce(s, { type: 'note', ts: 9, item: 'a', text: 'fresh' } as never);
    expect(s.items[0].autoNote).toBeUndefined();
    expect(s.items[0].noteAt).toBe(9);
  });
});

describe('order: technical debt before new designs', () => {
  const item = (id: string, stage: string, status: string, extra: object = {}) => ({
    id,
    text: id,
    kind: 'step',
    status,
    stage,
    ...extra,
  });
  it('dropqa removes only stale auto-created QA squares and keeps fresh ones', () => {
    const now = 1_700_100_000_000;
    const s: any = {
      task: { id: 'T', title: 't', ts: 1 },
      items: [
        item('a', 'Development', 'done', { doneAt: now - 10 * 3600_000 }),
        item('b', 'Development', 'done', { doneAt: now - 60_000 }),
        item('qa.a', 'Development QA', 'todo', { qaOf: 'a' }),
        item('qa.b', 'Development QA', 'todo', { qaOf: 'b' }),
      ],
      stall: 0,
      parked: [],
    };
    const r: any = reduce(s, { type: 'dropqa', ts: now, hours: 4 } as never);
    expect(r.items.map((i: any) => i.id)).toEqual(['a', 'b', 'qa.b']);
  });
  it('a new design is not offered or started while development, its QA or a finished design QA is open', async () => {
    const { nextItem, reduce: red } = await import('../devflow/core/wf-core.mjs');
    const s: any = {
      task: { id: 'T', title: 't', ts: 1 },
      items: [
        item('K.d', 'Design', 'todo'),
        item('R.1', 'Development', 'done', { doneAt: 1 }),
        item('qa.R.1', 'Development QA', 'todo', { qaOf: 'R.1' }),
      ],
      stall: 0,
      parked: [],
      qaPerItem: true,
    };
    expect((nextItem(s) as any).id).toBe('qa.R.1');
    expect(() => red(s, { type: 'doing', ts: 5, item: 'K.d' } as never)).toThrow(
      /never starts while Development/,
    );
  });
});

describe('blocked development holds designs back', () => {
  it('a blocked Development or Development QA item keeps a design from being offered or started', async () => {
    const { nextItem, reduce: red } = await import('../devflow/core/wf-core.mjs');
    const s: any = {
      task: { id: 'T', title: 't', ts: 1 },
      items: [
        { id: 'K.d', text: 'd', kind: 'step', status: 'todo', stage: 'Design' },
        {
          id: 'R.1',
          text: 'r',
          kind: 'step',
          status: 'blocked',
          stage: 'Development',
          needs: 'access',
          reason: 'needs the Mac',
        },
      ],
      stall: 0,
      parked: [],
    };
    expect(nextItem(s)).toBeNull();
    expect(() => red(s, { type: 'doing', ts: 5, item: 'K.d' } as never)).toThrow(
      /never starts while Development/,
    );
  });
});

describe('recheck is not held by an unstarted design', () => {
  it('openDevelopment ignores a todo Design but keeps a todo Development', async () => {
    const { openDevelopment } = await import('../devflow/core/wf-core.mjs');
    const s: any = {
      task: { id: 'T', title: 't', ts: 1 },
      items: [
        { id: 'K.d', text: 'd', kind: 'step', status: 'todo', stage: 'Design' },
        { id: 'dq.K.d', text: 'q', kind: 'step', status: 'todo', stage: 'Design QA' },
        { id: 'R.1', text: 'r', kind: 'step', status: 'todo', stage: 'Development' },
      ],
      stall: 0,
      parked: [],
    };
    expect(openDevelopment(s).map((i: any) => i.id)).toEqual(['R.1']);
  });
});

describe('generic Development QA never goes outdated (owner 29.11: "як qa може бути outdated?")', () => {
  it('nextItem does not offer a finished dev-qa step again after later work', async () => {
    const { nextItem } = await import('../devflow/core/wf-core.mjs');
    const s: any = {
      task: { id: 'T', title: 't', ts: 1 },
      lastAdd: 100,
      items: [
        { id: 'R.1', text: 'r', kind: 'step', status: 'done', stage: 'Development', doneAt: 150 },
        {
          id: 'dev-qa.1',
          text: 'q',
          kind: 'step',
          status: 'done',
          stage: 'Development QA',
          doneAt: 50,
        },
      ],
      stall: 0,
      parked: [],
    };
    expect((nextItem(s) as any)?.id).not.toBe('dev-qa.1');
  });
});

describe('QA is never skipped or not needed', () => {
  it('skip and na on a QA item throw; unskip reopens it and clears na', () => {
    const s: any = {
      task: { id: 'T', title: 't', ts: 1 },
      items: [
        { id: 'a', text: 'a', kind: 'step', status: 'done', stage: 'Development', doneAt: 1 },
        { id: 'qa.a', text: 'q', kind: 'step', status: 'todo', stage: 'Development QA', qaOf: 'a' },
      ],
      stall: 0,
      parked: [],
    };
    expect(() => reduce(s, { type: 'skip', ts: 2, item: 'qa.a', reason: 'x' } as never)).toThrow(
      /never skipped/,
    );
    expect(() => reduce(s, { type: 'na', ts: 2, item: 'qa.a' } as never)).toThrow(/never skipped/);
    const forced: any = reduce(s, {
      type: 'skip',
      ts: 2,
      item: 'qa.a',
      reason: 'x',
      na: true,
      force: true,
      ownerWord: 'owner said skip it',
    } as never);
    const back: any = reduce(forced, { type: 'unskip', ts: 3, item: 'qa.a' } as never);
    expect(back.items[1]).toMatchObject({ status: 'todo' });
    expect(back.items[1].na).toBeUndefined();
  });
});

describe('drop', () => {
  it('refuses a finished item without --force and removes it with --force', () => {
    const s: any = {
      task: { id: 'T', title: 't', ts: 1 },
      items: [
        {
          id: 'a',
          text: 'a',
          kind: 'step',
          status: 'done',
          stage: 'Development',
          doneAt: 1,
          evidence: 'x',
        },
      ],
      stall: 0,
      parked: [],
    };
    expect(() => reduce(s, { type: 'drop', ts: 2, item: 'a' } as never)).toThrow(/done with proof/);
    const r: any = reduce(s, { type: 'drop', ts: 2, item: 'a', force: true } as never);
    expect(r.items).toHaveLength(0);
  });
});

describe('a design that is not started does not hold back development', () => {
  it('development can start while a new design is still todo', () => {
    const s: any = {
      task: { id: 'T', title: 't', ts: 1 },
      items: [
        { id: 'K.d', text: 'k', kind: 'step', status: 'todo', stage: 'Design' },
        { id: 'R.1', text: 'r', kind: 'step', status: 'todo', stage: 'Development' },
      ],
      stall: 0,
      parked: [],
    };
    const r: any = reduce(s, { type: 'doing', ts: 5, item: 'R.1' } as never);
    expect(r.items.find((i: any) => i.id === 'R.1').status).toBe('doing');
  });
});

describe('blockers first', () => {
  it('a probe item is offered before everything else and may start out of order', () => {
    const s: any = {
      task: { id: 'T', title: 't', ts: 1 },
      items: [
        { id: 'A.1', text: 'a', kind: 'step', status: 'todo', stage: 'Development' },
        {
          id: 'P.1',
          text: 'probe access',
          kind: 'step',
          status: 'todo',
          stage: 'Tests',
          probe: true,
        },
      ],
      stall: 0,
      parked: [],
    };
    expect((nextItem(s) as any).id).toBe('P.1');
    const r: any = reduce(s, { type: 'doing', ts: 5, item: 'P.1' } as never);
    expect(r.items.find((i: any) => i.id === 'P.1').status).toBe('doing');
  });
  it('a CI or deploy item is blocked on cpd the moment it is added', () => {
    const s: any = { task: { id: 'T', title: 't', ts: 1 }, items: [], stall: 0, parked: [] };
    const r: any = reduce(s, {
      type: 'add',
      ts: 2,
      item: 'ci.9',
      kind: 'step',
      text: 'CI',
      stage: 'CI',
    } as never);
    expect(r.items[0]).toMatchObject({ status: 'blocked', needs: 'cpd' });
  });
});

describe('design items link to the canvas', () => {
  it('canvas sets the link on any item and rejects an empty one', () => {
    const s: any = {
      task: { id: 'T', title: 't', ts: 1 },
      items: [{ id: 'D.1', text: 'd', kind: 'step', status: 'done', stage: 'Design' }],
      stall: 0,
      parked: [],
    };
    const r: any = reduce(s, {
      type: 'canvas',
      ts: 2,
      item: 'D.1',
      link: 'Dev Console: boards 3-5',
    } as never);
    expect(r.items[0].canvas).toBe('Dev Console: boards 3-5');
    expect(() => reduce(s, { type: 'canvas', ts: 2, item: 'D.1', link: ' ' } as never)).toThrow(
      /canvas needs/,
    );
  });
});

describe('canvas link in the item description', () => {
  // owner 29.11 06:50: "я просив текстом не показувати посилання на канвас, тільки кнопка з копіюванням"
  it('aboutOf never shows a canvas link as text (only the copy button does)', async () => {
    const { aboutOf } = await import('../devflow/bin/wf-snapshot.mjs');
    const t = aboutOf(
      {
        id: 'D.1',
        stage: 'Design',
        status: 'done',
        evidence: 'boards at https://claude.ai/artifact/AbC123 ok',
        canvas: 'https://claude.ai/artifact/AbC123',
      },
      false,
    );
    expect(t).not.toMatch(/claude\.ai/);
    expect(t).not.toMatch(/^Canvas:/);
  });
});

describe('widget next step follows wf order', () => {
  it('names development QA, not a new design, while tech debt is open', async () => {
    const { nextStepOf } = await import('../devflow/bin/wf-snapshot.mjs');
    const items: any[] = [
      { id: 'K.d', text: 'k', kind: 'step', status: 'todo', stage: 'Design' },
      {
        id: 'qa.R.1',
        text: 'q',
        kind: 'step',
        status: 'todo',
        stage: 'Development QA',
        qaOf: 'R.1',
      },
    ];
    const next: any = nextStepOf('T', items, new Set(), items[1]);
    expect(next.id).toBe('qa.R.1');
  });
});

describe('an unstarted design never holds back Development QA', () => {
  it('doing works on a QA item while a new design is still todo', () => {
    const s: any = {
      task: { id: 'T', title: 't', ts: 1 },
      items: [
        { id: 'K.d', text: 'k', kind: 'step', status: 'todo', stage: 'Design' },
        { id: 'dev-qa.3', text: 'q', kind: 'step', status: 'todo', stage: 'Development QA' },
      ],
      stall: 0,
      parked: [],
    };
    const r: any = reduce(s, { type: 'doing', ts: 5, item: 'dev-qa.3' } as never);
    expect(r.items.find((i: any) => i.id === 'dev-qa.3').status).toBe('doing');
  });
});

describe('snapshot staleness equals the wf core', () => {
  it('a finished development step makes tests outdated, never Development QA, in both', async () => {
    const { staleIds } = await import('../devflow/bin/wf-snapshot.mjs');
    const { staleItems } = await import('../devflow/core/wf-core.mjs');
    const items: any[] = [
      { id: 'tests.1', text: 't', kind: 'step', status: 'done', stage: 'Tests', doneAt: 10 },
      {
        id: 'dev-qa.1',
        text: 'q',
        kind: 'step',
        status: 'done',
        stage: 'Development QA',
        doneAt: 11,
      },
      { id: 'R.1', text: 'r', kind: 'step', status: 'done', stage: 'Development', doneAt: 20 },
    ];
    const events = [{ type: 'done', item: 'R.1', ts: 20 }];
    const core = staleItems({ items, lastAdd: 20 } as never)
      .map((i: any) => i.id)
      .sort();
    const snap = [...staleIds(items, events)].sort();
    expect(snap).toEqual(core);
    expect(core).toEqual(['tests.1']);
  });
});

describe('Design QA inherits the design canvas (owner 29.11)', () => {
  it('canvasOf gives a design QA item the link of the design it checks', async () => {
    const { canvasOf } = await import('../devflow/bin/wf-snapshot.mjs');
    const items = [
      { id: 'D.1', canvas: 'https://claude.ai/artifact/AbC' },
      { id: 'dq.D.1', qaOf: 'D.1', qaKind: 'design' },
      { id: 'qa.B.1', qaOf: 'B.1', qaKind: 'dev' },
    ];
    expect(canvasOf(items, items[1])).toBe('https://claude.ai/artifact/AbC');
    expect(canvasOf(items, items[2])).toBe('');
  });
});

describe('outdated CI/deploy step is re-proven only by a real cpd run', () => {
  const s = (): any => ({
    task: { id: 'T', title: 't', ts: 1 },
    items: [
      {
        id: 'ci.1',
        text: 'CI green',
        kind: 'step',
        status: 'done',
        stage: 'CI',
        outdated: true,
        evidence: 'old',
        doneAt: 1,
      },
    ],
    stall: 0,
    parked: [],
  });
  it('plain done is refused, viaCpd (fresh cpd word + run id) is accepted', () => {
    const ev = { type: 'done', ts: 5, item: 'ci.1', evidence: 'CI run 46362827848 success' };
    expect(() => reduce(s(), ev as never)).toThrow(/real cpd run/);
    expect(() => reduce(s(), { ...ev, viaCpd: true } as never)).not.toThrow();
  });
});

/** SPO-639: the widget summary (one short line per task) — wf field, Linear block, snapshot, mandatory Stop check. */
import { describe, expect, it } from 'vitest';
// @ts-expect-error — plain .mjs without type declarations
import {
  cleanSummary,
  emptyState,
  reduce,
  renderStatus,
  SUMMARY_MAX,
} from '../devflow/core/wf-core.mjs';
// @ts-expect-error — plain .mjs without type declarations
import { buildEvent } from '../devflow/bin/wf.mjs';
// @ts-expect-error — plain .mjs without type declarations
import { extractWidgetSummary, pullSummary } from '../devflow/core/wf-linear.mjs';
// @ts-expect-error — plain .mjs without type declarations
import { decideSummary } from '../devflow/core/wf-stop.mjs';
// @ts-expect-error — plain .mjs without type declarations
import { summarize } from '../devflow/bin/wf-snapshot.mjs';

const T = 1000;
const started = (summary?: string) =>
  reduce(emptyState(), {
    type: 'start',
    ts: T,
    task: 'SPO-1',
    title: 'x',
    ...(summary ? { summary } : {}),
  });

describe('widget summary', () => {
  it('cleanSummary collapses whitespace, strips markdown and caps the length', () => {
    expect(cleanSummary('  **Hello**\n  `world`  ')).toBe('Hello world');
    const long = cleanSummary('a'.repeat(300));
    expect(long.length).toBe(SUMMARY_MAX);
    expect(long.endsWith('…')).toBe(true);
  });

  it('start --summary stores it; the summary event sets it; empty text is refused', () => {
    expect(started('Short line').task.summary).toBe('Short line');
    const s = reduce(started(), { type: 'summary', ts: T, text: 'New line' });
    expect(s.task.summary).toBe('New line');
    expect(() => reduce(started(), { type: 'summary', ts: T, text: '  ' })).toThrow(
      /summary needs text/,
    );
  });

  it('summary can target a parked task', () => {
    const s = reduce(started(), { type: 'also', ts: T, task: 'SPO-2', title: 'y' });
    const t = reduce(s, { type: 'summary', ts: T, task: 'SPO-1', text: 'Parked one' });
    expect(t.parked[0].task.summary).toBe('Parked one');
    expect(() => reduce(s, { type: 'summary', ts: T, task: 'SPO-9', text: 'x' })).toThrow(
      /no task/,
    );
  });

  it('buildEvent reads the flag and the summary command', () => {
    const e = buildEvent(
      'start',
      { positional: ['SPO-1', 'Title'], flags: { summary: 'Line' } },
      T,
    );
    expect(e).toMatchObject({ task: 'SPO-1', title: 'Title', summary: 'Line' });
    expect(buildEvent('summary', { positional: ['a', 'b'], flags: {} }, T)).toMatchObject({
      type: 'summary',
      text: 'a b',
    });
  });

  it('status warns while a task has no summary and stays quiet once it has one', () => {
    expect(renderStatus(started())).toMatch(/wf summary/);
    expect(renderStatus(started('Line'))).not.toMatch(/wf summary/);
  });

  it('snapshot summarize carries the cleaned summary', () => {
    expect(summarize('SPO-1', [], true, null, T, [], 't', ' **Hi** there ').summary).toBe(
      'Hi there',
    );
  });

  it('extractWidgetSummary takes the first paragraph under the heading, stops at the next heading', () => {
    const md = '# Goal\nText\n\n## Widget summary\nOne line\nsecond\n\nmore\n\n## Next\nx';
    expect(extractWidgetSummary(md)).toBe('One line second');
    expect(extractWidgetSummary('**Widget summary**\nBold form')).toBe('Bold form');
    expect(extractWidgetSummary('no block here')).toBe('');
    expect(extractWidgetSummary(undefined)).toBe('');
  });

  it('pullSummary needs a key and reads the description', async () => {
    expect(await pullSummary({ task: 'SPO-1', env: {} })).toBe('');
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: { issue: { description: '## Widget summary\nPulled' } } }),
    });
    expect(await pullSummary({ task: 'SPO-1', env: { LINEAR_API_KEY: 'k' }, fetchImpl })).toBe(
      'Pulled',
    );
  });

  it('Stop check blocks a fresh task without summary, lets summary, Linear text, stale and loops through', () => {
    const base = { state: started(), mtimeMs: T, now: T + 1000 };
    expect(decideSummary(base).block).toBe(true);
    expect(decideSummary({ ...base, state: started('ok') }).block).toBe(false);
    expect(decideSummary({ ...base, linearSummary: 'from linear' }).block).toBe(false);
    expect(decideSummary({ ...base, now: T + 7 * 3600 * 1000 }).block).toBe(false);
    expect(decideSummary({ ...base, input: { stop_hook_active: true } }).block).toBe(false);
    expect(decideSummary({ state: null }).block).toBe(false);
  });
});

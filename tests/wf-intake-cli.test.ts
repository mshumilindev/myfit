import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run, intakeFromTranscript } from '../devflow/bin/wf.mjs';
import { ownerMessages, mergeHost, mergedText } from '../devflow/core/wf-intake.mjs';

const line = (o: unknown) => JSON.stringify(o);
const transcript = [
  line({
    type: 'user',
    timestamp: '2026-11-28T10:00:00.000Z',
    message: { content: 'please change the widget label' },
  }),
  line({
    type: 'user',
    timestamp: '2026-11-28T10:01:00.000Z',
    message: { content: [{ type: 'tool_result', content: 'x' }] },
  }),
  line({
    type: 'attachment',
    attachment: {
      type: 'queued_command',
      origin: { kind: 'human' },
      timestamp: '2026-11-28T10:02:00.000Z',
      prompt: [
        { type: 'text', text: '<system-reminder>time</system-reminder>' },
        { type: 'text', text: 'a mid-turn request to add something' },
      ],
    },
  }),
].join('\n');

describe('the wf CLI files every owner message itself (hooks do not run in cloud sessions)', () => {
  it('parses both turn-opening and mid-turn messages, skipping tool results and reminders', () => {
    expect(ownerMessages(transcript, '').map((m) => m.text)).toEqual([
      'please change the widget label',
      'a mid-turn request to add something',
    ]);
  });
  it('files each once as R.n and moves the cursor', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-intake-'));
    run(['start', 'SPO-5', 'intake'], { dir });
    const tf = join(dir, 't.jsonl');
    mkdirSync(dir, { recursive: true });
    writeFileSync(tf, transcript);
    writeFileSync(join(dir, 'wf-intake.json'), JSON.stringify({ ts: '2026-11-28T09:00:00.000Z' }));
    expect(intakeFromTranscript({ dir, transcript: tf })).toEqual(['R.1', 'R.2']);
    expect(intakeFromTranscript({ dir, transcript: tf })).toEqual([]);
    const items = JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8')).items;
    expect(items.filter((i: { id: string }) => i.id.startsWith('R.'))).toHaveLength(2);
  });
});

describe('a follow-up folds into open work instead of a new square', () => {
  const items = [
    { id: 'R.1', status: 'done', text: 'Owner request: recheck old' },
    { id: 'R.2', status: 'doing', text: 'Owner request: recheck roби швидше' },
    { id: 'R.3', status: 'todo', text: 'Owner request: dashboard colours' },
  ];
  it('finds the newest open item with a shared topic word', () => {
    expect(mergeHost(items, 'recheck має працювати за секунди')?.id).toBe('R.2');
    expect(mergeHost(items, 'dashboard ще темніший')?.id).toBe('R.3');
  });
  it('does not merge unrelated or finished work', () => {
    expect(mergeHost(items, 'змінити шрифт кнопок')).toBeNull();
    expect(mergeHost([items[0]], 'recheck ще')).toBeNull();
  });
  it('keeps the merged text within the item limit', () => {
    expect(mergedText('x'.repeat(290), 'y'.repeat(100)).length).toBeLessThanOrEqual(300);
    expect(mergedText('A', 'b  c')).toBe('A + b c');
  });
});

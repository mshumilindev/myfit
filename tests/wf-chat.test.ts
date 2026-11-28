import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain mjs module
import { run } from '../devflow/bin/wf.mjs';

const GOOD = 'https://claude.ai/code/session_01WuEMY4x6u2iBRhLMKm8eo6';

describe('wf chat binds a task to its Claude chat', () => {
  it('stores a claude.ai link and rejects anything else', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-chat-'));
    expect(run(['start', 'SPO-1', 'demo'], { dir }).code).toBe(0);
    expect(run(['chat', 'https://evil.example/x'], { dir }).code).not.toBe(0);
    expect(run(['chat', GOOD], { dir }).code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'wf.json'), 'utf8')).task.chat).toBe(GOOD);
  });
});

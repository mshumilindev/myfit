import { describe, expect, it } from 'vitest';
import { readFileSync, statSync } from 'node:fs';

const HOOKS = ['post-commit', 'post-merge', 'post-checkout', 'post-rewrite'];

describe('git events republish the widget snapshot for free', () => {
  it.each(HOOKS)('%s is executable and delegates to the trigger', (h) => {
    const p = `.githooks/${h}`;
    expect(statSync(p).mode & 0o111).toBeGreaterThan(0);
    expect(readFileSync(p, 'utf8')).toContain('wf-publish-trigger');
  });
  it('the trigger runs wf-publish detached and never fails git', () => {
    const t = readFileSync('.githooks/wf-publish-trigger', 'utf8');
    expect(t).toContain('devflow/bin/wf-publish.mjs');
    expect(t).toContain('nohup');
    expect(t.trim().endsWith('exit 0')).toBe(true);
  });
});

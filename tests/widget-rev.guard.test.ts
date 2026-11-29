/** The self-updater compares the `devflow-widget-rev:` marker with the running `widgetRev`; they must never diverge,
 *  otherwise the widget silently stays on an old build ("up to date") — seen 29.11 (marker 92, widgetRev 96..100). */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('widget build number', () => {
  it('marker comment equals widgetRev', () => {
    const src = readFileSync('devflow/native/ProgressWidget.swift', 'utf8');
    const marker = Number(/devflow-widget-rev: (\d+)/.exec(src)?.[1]);
    const rev = Number(/^let widgetRev = (\d+)/m.exec(src)?.[1]);
    expect(Number.isFinite(marker)).toBe(true);
    expect(marker).toBe(rev);
  });
});

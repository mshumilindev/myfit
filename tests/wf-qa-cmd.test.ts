import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
// @ts-expect-error plain .mjs helper
import { buildCmd } from '../devflow/bin/wf-qa.mjs';

describe('widget QA command builder (R.222)', () => {
  it('expands first and always restores the collapsed view last', () => {
    for (const line of [
      buildCmd('full', '2'),
      buildCmd('bento'),
      buildCmd('sweep'),
      buildCmd('raw', 'tab 3; hover R.5'),
    ]) {
      const parts = line.split('; ');
      expect(parts[0]).toBe('expand');
      expect(parts[parts.length - 1]).toBe('off');
    }
  });
  it('reaches any mode and tab', () => {
    expect(buildCmd('full', '5')).toContain('mode full; tab 5');
    expect(buildCmd('bento', '0')).toContain('mode bento; tab 0');
    expect(() => buildCmd('full', '9')).toThrow();
  });
  it('raw strips duplicate expand/off so the wrapper stays outermost', () => {
    expect(buildCmd('raw', 'off; tab 1; expand')).toBe('expand; tab 1; off');
  });
  it('the widget implements the expand and sweep verbs', () => {
    const src = readFileSync('devflow/native/ProgressWidget.swift', 'utf8');
    expect(src).toContain('case "expand":');
    expect(src).toContain('case "sweep":');
    expect(src).toContain('shots/shot.png');
  });
});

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

describe('Up next sits under the progress bar (R.224)', () => {
  it('is half the card width, level with the percent, with a hover tooltip', () => {
    const src = readFileSync('devflow/native/ProgressWidget.swift', 'utf8');
    expect(src).toContain('let upW = tw / 2');
    expect(src).toContain('fit("Up next: " + c.runUp, 11, false, upW)');
    expect(src).toMatch(
      /cutTips\.append\(\(NSRect\(x: ix, y: track\.maxY \+ 2, width: upW[^"]*"Up next: " \+ c\.runUp/,
    );
    expect(src).not.toContain('if tu > 0 { ty += 4;');
  });
});

describe('Answered questions block (R.228)', () => {
  it('toggles open, lists every question with its answer and has a QA command', () => {
    const src = readFileSync('devflow/native/ProgressWidget.swift', 'utf8');
    expect(src).toContain('var answeredOpen = false');
    expect(src).toContain('self.answeredOpen.toggle()');
    expect(src).toContain('Dismissed, no answer needed');
    expect(src).toContain('case "answered":');
    expect(src).not.toContain('.suffix(3)\n        if open.isEmpty && settled.isEmpty');
  });
});

describe('QA leaves no trace (R.231)', () => {
  it('"off" closes the Answered block again; it is closed by default', () => {
    const src = readFileSync('devflow/native/ProgressWidget.swift', 'utf8');
    expect(src).toContain('var answeredOpen = false');
    expect(src).toMatch(/loadPreview = -1; answeredOpen = false/);
  });
});

describe('dismissed questions are not listed (R.232)', () => {
  it('only answered questions reach the Answered block', () => {
    const src = readFileSync('devflow/native/ProgressWidget.swift', 'utf8');
    expect(src).toContain(
      'let settled = c.questions.filter { $0.status == "answered" }.reversed()',
    );
    expect(src).not.toContain('let settled = c.questions.filter { $0.status != "open" }');
  });
});

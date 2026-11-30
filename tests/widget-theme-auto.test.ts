import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const src = readFileSync('devflow/native/ProgressWidget.swift', 'utf8');

describe('widget theme follows macOS (owner 30.11, R.187)', () => {
  it('has no Day/Night button and no stored manual choice', () => {
    expect(src).not.toMatch(/\\u\{2600\} Day/);
    expect(src).not.toMatch(/\\u\{263E\} Night/);
    expect(src).not.toMatch(/devflow\.dark/);
    expect(src).not.toMatch(/darkTheme\.toggle\(\)/);
  });
  it('derives the theme from the system appearance and redraws when it flips', () => {
    expect(src).toMatch(/var darkTheme: Bool \{ systemIsDark\(\) \}/);
    expect(src).toMatch(/effectiveAppearance/);
    expect(src).toMatch(/lastDark/);
  });
});

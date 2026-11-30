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

describe('footer counters (owner 30.11)', () => {
  it('partition every item once over all statuses and the buttons always take their own row', () => {
    for (const k of [
      'done',
      'in progress',
      'to do',
      'paused',
      'need approval',
      're-checking',
      're-verifying',
      're-run',
      'blocked',
      'skipped',
      'locked',
    ])
      expect(src).toContain(`"${k}"`);
    expect(src).toMatch(/tally\[k, default: 0\] \+= 1/);
    expect(src).toMatch(/let sameRow = false/);
    // an unknown status is counted as "other", never dropped, so the sum always equals the total
    expect(src).toMatch(/\(other\) other/);
    expect(src).toMatch(/!known\.contains\(\$0\.key\)/);
  });
});

describe('widget is live on the fly (owner 30.11): latency limits are a contract', () => {
  it('polls state every 2 s or faster and checks for a new build within 3 s', () => {
    expect(src).toMatch(
      /Timer\.scheduledTimer\(withTimeInterval: 2, repeats: true\) \{ _ in\s+\/\/ owner 30\.11/,
    );
    expect(src).toMatch(/timeIntervalSince\(lastUpdateCheck\) < 3 \{ return \}/);
  });
  it('publishes a state change at most 1 s after the previous push', () => {
    const cfg = JSON.parse(readFileSync('devflow/devflow.config.json', 'utf8'));
    expect(cfg.publish.minIntervalMs).toBeLessThanOrEqual(1000);
  });
});

describe('Later panel (owner 30.11): no progress, no padlocks', () => {
  it('shows only the count and never draws a padlock inside Later', () => {
    expect(src).toMatch(/if g == "Later" \{ text\("\\\(its\.count\)"/);
    expect(src).toMatch(/if g != "Later" \{ drawPadlock\(r\) \}/);
  });
});

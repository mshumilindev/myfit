import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const swift = readFileSync('devflow/native/ProgressWidget.swift', 'utf8');

describe('categories and blocks collapse by themselves when fully closed (R.241)', () => {
  it('collapse state is derived from completeness; a click override resets when completeness changes', () => {
    expect(swift).toMatch(/func isShut\(_ key: String, full: Bool\) -> Bool \{/);
    expect(swift).toMatch(
      /if lastFullState\[key\] != full \{ lastFullState\[key\] = full; shutOverride\[key\] = nil \}/,
    );
    expect(swift).toMatch(/return shutOverride\[key\] \?\? full/);
    expect(swift).not.toMatch(/collapsedBlocks/);
  });
  it('a closed category draws only its header and skips the squares; a click on the header flips it', () => {
    expect(swift).toMatch(/catShut = isShut\(ck, full: full\)/);
    expect(swift).toMatch(/if catShut \{ y \+= 6; continue \}/);
    expect(swift).toMatch(/self\.toggleShut\(ck, full: full\)/);
  });
  it('blocks use the same rule, and an opened item keeps its category open', () => {
    expect(swift).toMatch(/self\.isShut\("b\\\(c\.task\)\\\(bk\)", full: bfull2\)/);
    expect(swift).toMatch(/its\.contains\(where: \{ \$0\.id == s\.1 \}\) \{ catShut = false \}/);
  });
});

describe('review fixes (R.241 verifier)', () => {
  it('the Bento block tile opens the block under the same key the Full view reads', () => {
    expect(swift).toMatch(/lastFullState\[bkey\] = true; self\.shutOverride\[bkey\] = false/);
  });
  it('a block holding the opened item stays open', () => {
    expect(swift).toMatch(/&& !holdsSel \{ continue \}/);
  });
});

describe('scroll stays light (R.242)', () => {
  it('squares outside the visible band are not painted, but stay registered for lookups', () => {
    expect(swift).toMatch(
      /let vis = r\.maxY >= \(cullTop \?\? scrollY\) - 60 && r\.minY <= \(cullTop \?\? scrollY\) \+ \(cullH \?\? bounds\.height\) \+ 60/,
    );
    expect(swift).toMatch(/if draw && !vis \{\n\s+squares\.append/);
    expect(swift).toMatch(/if draw && !vis \{\n\s+squares\.append[^\n]*\n[^\n]*\n\s+hits\.append/);
    expect(swift).toMatch(/if draw && vis \{\n\s+if it\.reverify \{/);
  });
});

describe('scroll band cache and auto-collapse after QA (R.244, R.245)', () => {
  it('a scroll tick blits a cached band; every other redraw renders directly and drops the band', () => {
    expect(swift).toMatch(/func bandImage\(\) -> NSImage\?/);
    expect(swift).toMatch(/scrollOnly = true\n\s+needsDisplay = true/);
    expect(swift).toMatch(/if scrollOnly && !composer && !collapsed, let img = bandImage\(\)/);
    expect(swift).toMatch(/band = nil\n\s+contentHeight = render\(bounds\.width, true\)/);
    expect(swift).toMatch(/case "wheel":/);
  });
  it('the QA channel collapses the panel by itself after a session unless "keep" or "off" was sent', () => {
    expect(swift).toMatch(/me\.view\.autoOffAt, Date\(\) > t/);
    expect(swift).toMatch(/!wordsOf\.contains\("keep"\)/);
    expect(swift).toMatch(/case "keep": autoOffAt = nil/);
  });
});

describe('perf probe (R.246)', () => {
  it('scroll frames, place() and refreshes are timed into perf.txt on the Mac', () => {
    expect(swift).toMatch(/final class Perf \{/);
    expect(swift).toMatch(/Perf\.blit\.append\(Perf\.ms\(perfT0\)\)/);
    expect(swift).toMatch(/Perf\.place\.append\(Perf\.ms\(perfT0\)\)/);
    expect(swift).toMatch(/shots\/perf\.txt/);
  });
});

describe('perf command (R.246)', () => {
  it('the QA channel can time 40 band ticks against 40 full ticks and report them in the log', () => {
    expect(swift).toMatch(/case "perf":/);
    expect(swift).toMatch(/Perf\.line\("band-ticks", bl\)/);
  });
});

describe('scroll hitches measured on the Mac (R.246)', () => {
  it('hover redraws wait for the scroll to settle and the band is five screens, so a trackpad scroll rarely rebuilds it', () => {
    expect(swift).toMatch(/if Date\(\)\.timeIntervalSince\(lastScrollAt\) < 0\.3 \{ return \}/);
    expect(swift).toMatch(/let top = max\(0, scrollY - h \* 2\)/);
    expect(swift).toMatch(/contentHeight - top\), h \* 5\)/);
  });
});

describe('the open Full view pulses gently (R.246)', () => {
  it('a full layout costs ~108 ms on the Mac, so the open view repaints its pulse at 2 fps and rests after a scroll', () => {
    expect(swift).toMatch(/if fullOpen && self\.pulseTick % 5 != 0 \{ return \}/);
    expect(swift).toMatch(
      /if fullOpen && Date\(\)\.timeIntervalSince\(self\.view\.lastScrollAt\) < 1\.0 \{ return \}/,
    );
  });
});

describe('the cpd button says what it does (R.247)', () => {
  it('it copies the word cpd, so it is called Copy cpd, never Run cpd', () => {
    expect(swift).toMatch(/chip\("Copy cpd"/);
    expect(swift).not.toMatch(/Run (full )?cpd/);
    expect(readFileSync('devflow/dashboard/ui/views.js', 'utf8')).not.toMatch(/Run cpd/);
  });
});

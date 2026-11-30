import { describe, expect, it } from 'vitest';
import { categoryMismatch } from '../devflow/core/wf-core.mjs';

describe('categoryMismatch: the text label must match the category it sits in', () => {
  const labels: Array<[string, string]> = [
    ['design', 'Design'],
    ['spike', 'Spike'],
    ['risk', 'Risk'],
    ['plan', 'Plan'],
    ['tests', 'Tests'],
    ['legal', 'Legal'],
  ];
  for (const [label, stage] of labels) {
    it(`${label}: matches ${stage}, mismatches Development`, () => {
      expect(categoryMismatch(`${label}: do it`, stage)).toBeNull();
      expect(categoryMismatch(`${label.toUpperCase()} — do it`, stage)).toBeNull();
      expect(categoryMismatch(`  ${label}- do it`, 'Development')).toEqual({
        want: stage,
        have: 'Development',
      });
    });
  }
  it('plain text, a non-label prefix or a mid-sentence word is ignored', () => {
    expect(categoryMismatch('write the design doc', 'Tests')).toBeNull();
    expect(categoryMismatch('designer: x', 'Tests')).toBeNull();
    expect(categoryMismatch('design', 'Tests')).toBeNull();
    expect(categoryMismatch(undefined, 'Tests')).toBeNull();
    expect(categoryMismatch(null, 'Tests')).toBeNull();
  });
  it('the Later lane never mismatches; a missing stage reads as Development', () => {
    expect(categoryMismatch('design: x', 'Later')).toBeNull();
    expect(categoryMismatch('design: x', undefined)).toEqual({
      want: 'Design',
      have: 'Development',
    });
    expect(categoryMismatch('design: x', '')).toEqual({ want: 'Design', have: 'Development' });
  });
  it('a feature stage ranks by its base and reports the full stage name', () => {
    expect(categoryMismatch('plan: x', 'Development · Alpha')).toEqual({
      want: 'Plan',
      have: 'Development · Alpha',
    });
  });
});

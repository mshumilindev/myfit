// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain mjs module
import { squareGrid } from '../devflow/dashboard/ui/views.js';

const item = (id: string, over: object) => ({
  id,
  text: `t ${id}`,
  kind: 'step',
  stage: 'Design',
  status: 'done',
  ...over,
});

describe('dashboard category squares (owner 29.11)', () => {
  it('draws a bar under the category title and paints re-verifying squares fuchsia, not done', () => {
    const t = {
      items: [item('d.1', {}), item('d.2', { reverify: true }), item('d.3', { status: 'doing' })],
    };
    const grid = squareGrid(t) as HTMLElement;
    const cat = [...grid.querySelectorAll('.sq-cat')].find((c) =>
      c.textContent?.includes('Design'),
    )!;
    expect(cat.querySelector('.sq-h + .sq-bar')).not.toBeNull();
    expect(cat.querySelectorAll('.sq.s-reverify').length).toBe(1);
    expect(cat.querySelector('.sq-fill.s-reverify')).not.toBeNull();
    expect(cat.querySelector('.sq-h .t-m')?.textContent).toBe('1/3');
  });
});

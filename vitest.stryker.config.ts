import { defineConfig } from 'vitest/config';

/** Mutation runs only the fast wf tests that import devflow/core directly (those that spawn the CLI are too slow per mutant). */
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: [
      'tests/wf-approve-seeds.test.ts',
      'tests/wf-autonote.test.ts',
      'tests/wf-autostart.test.ts',
      'tests/wf-bud-lane.test.ts',
      'tests/wf-category-mismatch.test.ts',
      'tests/wf-chat.test.ts',
      'tests/wf-intake-cli.test.ts',
      'tests/wf-intake.test.ts',
      'tests/wf-linear.test.ts',
      'tests/wf-locked.test.ts',
      'tests/wf-metrics.test.ts',
      'tests/wf-pct.test.ts',
      'tests/wf-qa-per-item.test.ts',
      'tests/wf-questions.test.ts',
      'tests/wf-queue.test.ts',
      'tests/wf-reducer-cases.test.ts',
      'tests/wf-seed.test.ts',
      'tests/wf-shipped-request.test.ts',
      'tests/wf-snapshot.test.ts',
      'tests/wf-stage-order.test.ts',
      'tests/wf-state-queries.test.ts',
      'tests/wf-summary.test.ts',
      'tests/wf-triage.test.ts',
      'tests/wf-validate.test.ts',
      'tests/wf-views.test.ts',
      'tests/wf-watch.test.ts',
      'tests/wf-watchdog-liveness.test.ts',
      'tests/wf-weak-canvas.test.ts',
    ],
  },
});

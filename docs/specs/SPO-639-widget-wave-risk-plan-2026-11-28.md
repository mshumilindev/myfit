# SPO-639: risk assessment and plan for open questions, loading screen and locked items (bud)

Designs approved by the owner on 28.11.2026 (canvas boards Questions*, Load*, Locked*, CardKinds).

## Inventory (what changes, who reads it)

| Place                                                        | Change                                                                                                                              | Readers                                                                           | Risk                                                                      | Check                                                              |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `devflow/core/wf-core.mjs`                                   | `locked` flag, `lock`/`unlock` events, `isLockedNow`, gate in `doing`, `nextItem`, `blockingStage`; later `ask`/`answer`/`dismissq` | CLI, snapshot, stop hook, intake hook, dashboard collector, widget (via snapshot) | H: a wrong gate hides or traps work                                       | `tests/wf-locked.test.ts`, wf, wf-queue, wf-seed, stage-sync guard |
| `devflow/core/wf-stop.mjs`                                   | locked items do not count as open                                                                                                   | Stop hook in every chat                                                           | H: a locked item must never trap a session; an open item must still block | test with both cases                                               |
| `devflow/core/wf-intake.mjs`, `wf.mjs`, `wf-intake-hook.mjs` | `bud:` parsing, `L.n` locked items                                                                                                  | every owner message                                                               | M: a normal message wrongly read as `bud:`                                | `budOf` only matches at the very start                             |
| `wf-snapshot.mjs`                                            | `locked`, `lockedNow`, counts, `questions`, `loading` milestones                                                                    | widget, dashboard                                                                 | M                                                                         | snapshot tests                                                     |
| `ProgressWidget.swift`                                       | lock squares, Later group, pill count, loading milestones, window anchor, question block                                            | the macOS widget                                                                  | H: only syntax-checked in the cloud                                       | CI job `widget-compile` (macOS swiftc), owner check on localhost   |
| `dashboard/ui`, `collector.mjs`                              | same states                                                                                                                         | Dev Console                                                                       | L                                                                         | dashboard tests                                                    |
| rules `progress-reporting.md`                                | `bud:` command                                                                                                                      | every chat                                                                        | L                                                                         | text                                                               |

## Risk register

1. Locked item opens too early or never. Mitigation: gate is one pure function; tests for todo/doing/blocked/skipped. Detect: `wf-locked.test.ts`.
2. Locked item traps the Stop hook or hides the real next step. Detect: stop test (blocks with a real open item, passes with only locked).
3. `bud:` false positive. Only a message starting with `bud:`; the filed item is visible and can be skipped with `wf skip --na`.
4. Locked item makes finished work outdated. `lastAdd` is not touched by locked adds (tested).
5. Percent drops below 100 with locked items. Intended (owner: they count in the total, not as done); stated in the rule.
6. Swift does not compile. Detect: CI macOS job; only small, syntax-checked changes per step.
7. Window anchor change moves a user-dragged widget. Keep `customAnchor`; only the default changes.
8. Loading milestones show a false state. Milestones come from real steps in `loadSnapshot`; failure shows the failed step.

## Regression plan

Baseline (green before): wf, wf-queue, wf-seed, wf-intake-cli, stage-sync guard, dev-dashboard tests. Must not change: existing order gate, staleness, optional/na/reuse semantics, owner queue order. Browser check: dashboard states; widget on the owner's Mac.

## Plan

1. LK core (done): `locked`, events, gate, stop hook, `bud:` intake, tests, rule.
2. LK snapshot and dashboard: `locked`/`lockedNow`/Later group, lock squares.
3. LK widget: lock squares, Later group, pill count, tooltip, queue toggle "Do this last".
4. OQ core: `ask`/`answer`/`dismissq` events, CLI, inbox op, snapshot `questions`.
5. OQ widget and dashboard: question block with options, Copy question, Dismiss.
6. WL: snapshot `loading` milestones, widget loading/idle/offline, window default anchor top-right, dashboard states.
7. Tests for each step; Risk close-out at the end (re-run inventory, baseline green).

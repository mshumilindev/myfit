# SPO-639 · R.191 Spike: blocks and categories driven by Linear (2026-11-30)

Owner request: all widget blocks and categories must always come dynamically from Linear. A task may be spike-only, design-only, or everything. When to show the cpd block and the others, and how it is all configured. Never breaks.

## 1. What is hard-coded today (rg-verified)

| Place                                           | What is fixed                                                                                                                                    |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `wf-core.mjs` `STAGE_CANON`                     | the 13 categories and their order                                                                                                                |
| `wf.mjs` `PIPELINE_SEED` (line ~690)            | every task gets Design QA, Dev QA, Legal, Tests, 16 repo-specific quality gates (ESLint, jscpd, rules emulator...), CI, Deploy test, Deploy prod |
| `ProgressWidget.swift` `blockOf`/`blockNames`   | Preparation / Development / Verification / cpd / Other mapping                                                                                   |
| dashboard `views.js`                            | same grouping                                                                                                                                    |
| `wf-core.mjs` `LABEL_STAGE`, `categoryMismatch` | label words                                                                                                                                      |
| `devflow.config.json`                           | only project facts (repo, ports, logo) — no pipeline                                                                                             |

Consequence: a spike-only task still shows Design QA, gates, CI, Deploy (all "todo"), so it can never reach 100% and the cpd block appears when nothing ships.

## 2. Proposal: a task PROFILE, derived from Linear, stored in wf state

1. **Source of truth = the Linear issue** (description blocks + labels). `wf start <ID>` and `wf-sync` read it (read-only, `LINEAR_API_KEY`; offline = keep last profile).
2. **Blocks come from headings in the issue**: `## Spike`, `## Design`, `## Risk assessment`, `## Plan`, `## Development`, `## Legal`, `## Tests`, plus label `type:spike|design|dev|bug`. A present heading = that category exists. No heading = category absent (no squares, no block).
3. **Profile kinds** (resolved once, written as event `profile {kinds[], stages[]}`):
   - spike-only → Spike (+Risk if heading); no QA, gates, cpd.
   - design-only → Design (+Design QA); no gates/cpd.
   - dev/bug → Risk, Plan, Development(+Dev QA), Legal if heading, Tests, gates, CI, Deploy.
   - full feature → all.
4. **cpd block (CI, Deploy test, Deploy prod, E[cpd])** exists only when the profile ships code: profile includes Development or label `ships`. Shown from the start for those, hidden for spike/design-only. If the owner later says cpd for a spike task, the profile is upgraded explicitly (`wf profile --add ships`).
5. **Gates are project configuration, not core**: move the 16 gate commands to `devflow.config.json` → `pipeline.gates[]` (`id`, `text`, `cmd`, `when: ships`). Core only knows "a gate is a step with an optional command".
6. **Widget/dashboard blocks are data-driven**: snapshot carries `blocks: [{name, stages[]}]` computed by the core from the profile (`group` field per stage: preparation/development/verification/cpd/other), widget just draws what it receives (no `blockOf`). Unknown stage → "Other".
7. **Never breaks**: (a) profile resolution is pure and tolerant — failure falls back to the current full seed (today's behaviour), never to empty; (b) existing events/state keep working (old tasks without a profile = full profile); (c) adding/removing a heading in Linear changes only `todo` items, never done/doing ones (those stay, visible); (d) contract tests: each profile → exact stage list, progress reaches 100% when all its stages close, Later guard untouched.

## 3. Open questions for the owner

1. Is "heading in the issue = category exists" the right trigger, or do you prefer an explicit label per category?
2. For a task that starts as spike and later gets Development: auto-upgrade when a Development item is added, or only on your word?
3. Should Design QA be automatic for any task with a Design category (current rule) — yes assumed.

## 4. Interaction with existing (devflow is a tool, not Spotter UI)

- wf core/CLI/stop-hook/watchdog/snapshot/widget/dashboard: all read `stageList`/`PIPELINE_SEED`; change goes through one resolver so each consumer stays unchanged except grouping.
- Later (bud) guard, approval, paused, qa-per-item: unaffected (they act on items, not on stage presence).
- Legacy tasks (SPO-639 itself): no profile = full profile.
- Owner/roles: only the owner approves profile upgrades; Claude cannot hide categories on its own (hiding = `wf profile` with owner word).
- Linear: duplicates/related checked via R-items R.160 (no plain Development), R.186 (category guard).

## 5. Risks

| Risk                                  | L/I | Detect                                            |
| ------------------------------------- | --- | ------------------------------------------------- |
| Linear unreachable → empty profile    | M/H | fallback test: no key/offline = full seed         |
| Heading typo hides a category         | M/M | doctor warning lists categories found vs expected |
| Widget grouping drift                 | L/M | snapshot contract test + live screenshot          |
| Spike task never ships but shows 100% | L/L | intended                                          |

Next steps if approved: R.191 → design item (what a spike-only task looks like in the widget) → plan → development.

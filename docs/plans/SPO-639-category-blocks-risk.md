# SPO-639 R.168 — Risk assessment: category blocks (concept 13, "Timeline with phase icons")

Approved design: canvas Blocks13. Blocks: Preparation (Spike, Design, Risk, Plan), Development (Features, Design QA, Development QA),
Verification (Tests, Quality gate), cpd (CI, Deploy test, Deploy prod). Per-block percentage. Presentation only: no change to wf-core,
order, gates or stage names.

## Inventory (consumers of stage grouping)
| Place | How touched | Reads next | Risk | Detected by |
|---|---|---|---|---|
| widget Tasks tab, `groups`/`feats` loop (ProgressWidget.swift ~2050-2330) | wrapped into block headers + rail | squares[], hits[], selected detail position, pendingScroll | M: hit rects/hover move, detail opens under the wrong row | live click/hover shots of 1 square per block |
| widget `flow(g,...)` height pass (~2466) | block header height added | scroll height, pendingScroll | M: scroll jump / clipped bottom | shot at scroll bottom |
| widget stage list "every item by stage" (~2355) | none (flat list stays) | - | L | shot of that tab |
| widget approval card / next-step card | none (uses item ids, not groups) | - | L | shot |
| widget collapsed view / clusters | none (does not render groups) | - | L | shot collapsed |
| dashboard views.js 302-356, 477-491 | same grouping in two views | CSS `.sq`, order logic `featureAt` | M: two views diverge | dashboard screenshot both |
| dashboard views.js 703/745/1437 (`i.stage`) | none (per item) | - | L | grep after |
| wf-snapshot `stageList` | none (blocks computed client-side from stage names) | widget + dashboard | L | snapshot diff = empty |
| tests (wf.test.ts) | none (core unchanged) | - | L | 73 tests green |
Categories: data/schema no; formulas no; roles no; addons no; offline no; legal no; i18n no (English-only widget); perf: widget draws every 5/s pulse, block headers must stay O(groups); themes Day/Night, widths (compact/expanded).

## Register
1. Detail panel lands under a different row after headers shift (M/M) — selected-square shot per block.
2. Per-block % wrong or 100% with todo inside (M/H) — compute from item statuses, same rule as category bar; compare with `wf status`.
3. Unknown/new stage not inside any block (M/M) — fall into a trailing "Other" block, never dropped; check `groups` count equals items count.
4. Day theme contrast of rail/icons (L/M) — shot in Day.
5. Dashboard and widget divergence (M/M) — one shared mapping (stage -> block) in snapshot-free JS and Swift tables, both listed in a test of names.
Regression plan: baseline wf.test.ts (73), tsc syntax check of Swift (errors 0), live shots Night/Day, collapsed, scroll bottom; no wf-core change so no new core tests.
No High risk (presentation only), so no risk-reviewer before code.

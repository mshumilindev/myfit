# SPO-639 K.d: treemap clusters — risk assessment and dev plan

Approved designs: canvas v18 (live treemap, hover, open + back, plain list). Owner approval in chat 29.11 06:42.

## Rule (all categories)

Cluster view only when a category has 60+ items, 2+ topics with 4+ items, and the cluster view is shorter than the plain list. Else plain list as today. Development feature groups merge into one Development category. Tile area follows item count (sqrt softened, squarified); square size per tile is the largest that fits all real squares (3-14 px). In-progress shown by animation only (no text).

## Inventory (rg, whole repo)

| Place                                                                                                                                                                                                                                                                                   | How touched                                                    | Reader                   | Risk                                                 | Check                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------ | ---------------------------------------------------- | ----------------------------------------- |
| devflow/dashboard/ui/views.js `squareGrid`, `topicOf` (only consumer, line ~313/820)                                                                                                                                                                                                    | chip grouping replaced by threshold + treemap + drill-in state | Dev Console squares card | M: current chips cluster any category with 2+ topics | dev-dashboard tests + Playwright 1280/390 |
| devflow/dashboard/ui/styles.css `.cl-chip`, `.sq*`                                                                                                                                                                                                                                      | new `.tm-*` rules, chips removed                               | same                     | L: global class clash                                | prefix `tm-`, screenshot light/dark       |
| collector.mjs item fields (`cluster`, `amends`, `lockedNow`)                                                                                                                                                                                                                            | read-only                                                      | views                    | L                                                    | existing collector tests                  |
| ProgressWidget.swift squares                                                                                                                                                                                                                                                            | not touched here                                               | native widget            | L (follow-up R.107, needs Mac)                       | none now                                  |
| tests/dev-dashboard*.test.ts                                                                                                                                                                                                                                                            | no existing test reads `.cl-chip`/`sq-grid` (rg)               | -                        | L                                                    | add new tests                             |
| Categories: data (none, UI only), formulas (none), roles (dashboard single user), addons (n/a), offline (state from snapshot as before), 5 locales (dashboard English only), perf (<=500 squares, one squarify pass), legal (none), builds (dashboard served by node, widget separate). |

## Risk register

1. Thresholds hide work: a tile hides items. Mitigation: all real squares drawn, drill-in shows classic view. Detect: test every item rendered once.
2. Treemap overflow at 390 px. Detect: Playwright width 390, no horizontal scroll.
3. Squares too small to hover. Detect: min 3 px but tiles are inert; drill-in has normal 12 px squares.
4. In-progress not noticeable without text. Detect: screenshot shows pulse class on tile; reduced-motion keeps static outline.
5. Regression of plain list for small categories. Detect: test categories below threshold render unchanged squares.
6. State (open cluster) lost on poll refresh. Detect: test refresh keeps open cluster.

## Plan

1. Pure module `devflow/dashboard/ui/treemap.js`: shouldCluster(items), topicsOf, squarify, squareSize. Unit tests (threshold, area monotonic with count, size fits).
2. views.js: use module in squareGrid per category; open-cluster state in a module variable kept across refresh; back pill.
3. styles.css: `.tm-*` (hover lift/glow/Open pill, doing pulse + shimmer, reduced motion), remove `.cl-chip`.
4. Tests + Playwright screenshots 1280/390 dark/light; verifier; widget follow-up stays R.107.
   Gate: eslint, prettier, tests/wf*, tests/dev-dashboard*.

# SPO-639 · Widget queue: risk assessment + dev plan

Design: canvas "Progress Widget designs" v22 (Queue* boards). Owner decisions 28.11.2026: queue lives only in the open task, entry only from its Tasks tab; default category `Development · Queue`; cancel allowed until Claude starts the item.

## Channel (widget on the Mac -> Claude in the cloud)

Widget commits `inbox/<task>/<clientId>.json` to branch `wf-state` (git plumbing in its own clone, push; retry on non-fast-forward, queue on disk while offline). The cloud runs `wf inbox` (UserPromptSubmit, PostToolUse throttled to 15 s, Stop): fetch `wf-state`, turn every unseen file into a wf event. Idempotent by `clientId` (stored on the item). Publisher removes inbox files already applied.
Entry: `{v:1, clientId, op: enqueue|edit|move|up|cancel, task, text?, stage?, item?, ts}`.

## wf events (reducer, pure)

`enqueue` (id `Q.n` = max+1, `from:"owner"`, `clientId`, stage default `Development · Queue`, status todo; same clientId = no-op), `qedit`, `qmove` (stage), `qup` (earlier within its stage), `qcancel` (only todo; the item is removed). Not in the order gate bypass list: queue items obey category order.

## Inventory (consumers) and risks

| Place                                                               | Effect                                                                           | Risk                                 | Detected by                                          |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------- |
| wf-core EVENT_TYPES/validate/reduce                                 | new events                                                                       | M: unknown-type throw in old readers | wf-core tests; old events still reduce               |
| renderStatus / nextItem / decideStop                                | queue items are open todo                                                        | M: they hold the stop and the order  | stage-order tests + new queue tests                  |
| stageList                                                           | `Development · Queue` ranks as Development, after earlier features               | L                                    | stage-order test                                     |
| wf-snapshot blocks/next/etaOf                                       | new field `from`, count                                                          | L                                    | snapshot test                                        |
| widget Item parsing, groups, footer                                 | new field, new section, 2-row footer                                             | H: no cloud compile, layout          | syntax check, rev bump, owner screenshots            |
| dashboard views.js                                                  | queued lane, activity rows                                                       | L                                    | dev-dashboard test                                   |
| inbox auth (git push from Mac)                                      | may fail                                                                         | M                                    | widget shows "Not sent", retries; owner screenshot   |
| security: anyone who can push wf-state can add items                | accepted: same trust as the repo; text is data, never executed, capped 300 chars | M                                    | test: text with instructions becomes plain item text |
| Linear sync / wf-intake                                             | new items must not duplicate R.n logic                                           | L                                    | wf-sync untouched; test                              |
| detach guard                                                        | no host words in devflow                                                         | L                                    | detach test                                          |
| No data/legal/i18n impact (developer tooling, English-only widget). |

## Regression baseline

`npx vitest run tests/wf*.test.ts tests/devflow*.test.ts tests/dev-dashboard.test.ts` = 19 files / 139 tests green before changes.

## Order

Q.1 core events -> Q.2 inbox ingest -> Q.3 CLI + status -> Q.6 snapshot/dashboard -> Q.4 widget UI -> Q.5 widget writer -> Q.7 tests/docs/Linear.

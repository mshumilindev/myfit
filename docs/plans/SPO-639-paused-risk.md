# SPO-639 R.182 Paused state: risk assessment (before code)

Model: a Paused item keeps `status: doing` and gets `paused: {reason, at}` (like `needsApproval`). New events `pause` / `resume`. No new status, so every reducer rule that keys on `doing` keeps working.

| Place | How affected | Reads on | Risk | Check |
| --- | --- | --- | --- | --- |
| `devflow/core/wf-core.mjs` (reduce, event-name lists, `done`) | new events, flag cleared on done | everything via state | M: replay of old journals must not throw (unknown flag absent = fine) | wf.test.ts: pause/resume, done clears, old state unchanged |
| `devflow/bin/wf.mjs` | `pause`, `resume` commands | CLI users, hooks | L | wf.test.ts CLI case |
| `devflow/core/wf-stop.mjs` | a paused item must not block Stop forever: the chat waits for the owner | Stop hook | H: stuck chat or silent stop | wf-triage test: paused doing item lets stop pass like approval |
| `devflow/bin/wf-watch.mjs`, `wf-watchdog.mjs` | NO-DOING/STALL/UNATTENDED must treat a paused item as waiting, not as idle work | monitor, triage | M | triage tests |
| `devflow/bin/wf-snapshot.mjs` | item `paused`, doingCards entry keeps `paused` | widget, dashboard, band, statusline | M | wf-snapshot.test.ts |
| `devflow/native/ProgressWidget.swift` | colour, glyph, card, hover, counter | owner's widget | M: cannot compile here (no Swift on Linux) | tree-sitter syntax check, live capture after publish |
| `devflow/dashboard/ui/*`, `server/collector.mjs` | chip, legend, grid | Dev Console | L | dev-dashboard.test.ts |
| `wf-views.mjs`, `wf-bar.mjs`, `wf-statusline.mjs`, progress band mod | unknown flag ignored | text views | L | existing tests stay green |

Categories checked: data migration none (state file only, optional field); legal none (dev tooling, no user data); roles/addons none; offline none; performance none (one boolean); CI none.

Baseline before changes: `tests/wf.test.ts`, `wf-triage`, `wf-snapshot`, `wf-locked`, `wf-queue`, `dev-dashboard` green (83 + 35 verified today).

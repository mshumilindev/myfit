# Widget e2e scenarios (Development QA)

Run through the widget command channel (rev 103+): write the line to `~/.devflow/cmd` (with a fresh `~/.devflow/shot-on`),
the widget runs it and writes `~/.devflow/shots/cmd.png` + `cmd.txt` (`frames/f0..fN.png` for `frames N`).
Commands: `tab N`, `scroll N|bottom`, `hover ID`, `click ID`, `tap X Y` (viewport points = screenshot px / 2), `frames N`, `shot`.

| Scenario                             | Setup                                                       | Commands                             | Expect                                                                            |
| ------------------------------------ | ----------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------- |
| S1 open a skipped item (R.53)        | a skipped, not-na item (e.g. synthetic `QAT.1`)             | `click QAT.1; scroll bottom; shot`   | card shows "Copy reopen prompt" and "Not needed"                                  |
| S2 Not needed round trip (R.61/R.62) | S1 open                                                     | `tap 236 796; shot`, then `wf inbox` | button turns "Sending…" at once; state gets `na=true`; card says "Counts as done" |
| S3 recheck motion (R.77)             | `/tmp`-style marker in `recheck-running.json` with live pid | `frames 6`                           | squares shimmer between frames; widget stays responsive (R.87)                    |
| S4 cold start plaque (LP.4)          | restart widget                                              | `shot` at each phase                 | plaque sits where the widget will appear, then swaps to the widget                |

After the last check send `off`: it deletes `~/.devflow/shot-on`, collapses the panel and clears the selection (owner 29.11: always restore the minimized view).

Cold start (LP.4, R.55, R.65): `quit; frames 12 500` restarts the widget and photographs the loading screen every 0.5 s into `~/.devflow/shots/frames/`.

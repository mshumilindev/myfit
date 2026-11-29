# SPO-639 · Open questions block — spike (28.11.2026)

Owner request (21:51): in the task view, a block with open questions; designs first; the owner can answer in the widget or copy the question text and answer in chat.

## Decision (proposal)

- **Data (wf state, not Firestore):** `state.questions[]`: `{ id: "ASK.n", text ≤400, options?: ≤4 short strings, item?: wf item it concerns, status: open|answered|dismissed, answer?, askedAt, answeredAt?, via?: widget|chat|dashboard }`.
- **Events:** `ask`, `answer`, `dismissq` (reducer, journal stores ids and categories only, never the text). CLI: `wf ask "<question>" [--option a --option b] [--item ID]`, `wf answer ASK.n "<text>"`, `wf dismissq ASK.n`.
- **Owner side:** widget and dashboard write `inbox/<task>/<id>.json` op `answer` (same git-plumbing path as the queue); `wf inbox` ingests it idempotently. In chat the owner just answers; Claude runs `wf answer`. The hard intake (CLI files every owner message) keeps the chat answer from being lost.
- **Widget:** Tasks tab, block «Open questions (N)» above Queue. Row: question text (wrapped), option chips (tap = answer), `Answer…` (opens the composer with the question as context), `Copy question` (question + context line for pasting into chat), `Dismiss`. Collapsed state = header with count; answered questions fold into a muted «Answered» list for the session.
- **Dashboard:** the same card in the task view with an inline answer field and a copy button (POST `/api/queue` already guarded; add op `answer`).
- A question may point at an item (`--item`); it does not block the item by itself. The owner decides separately whether the item is blocked (`wf block --needs design`).

## Взаємодія з наявним

1. **wf-core/reducer:** new events only; existing events untouched; `progress()` unaffected (questions are not items, not counted). `renderStatus` gets one line «open questions: N».
2. **Stop hook (wf-stop):** open questions are listed under «чекає на мене», they never block the turn end by themselves.
3. **Snapshot (wf-snapshot.mjs):** new `questions` array per task (text clipped); widget/dashboard readers ignore unknown fields, so old widget builds keep working.
4. **Native widget:** new block in Tasks tab; composer reused (op kind `answer`); outbox/retry reused; pill count unchanged. Compile gate: CI job `Widget compiles (macOS swiftc)` + wf-state widget-gate.
5. **Dashboard:** `guard.mjs` already allows the one POST for `/api/queue`; `cleanOp` gets op `answer` (id ≤40, text ≤400).
6. **Inbox protocol:** `eventsFromInbox` maps `answer` → reducer event; unknown ops remain ignored.
7. **Journal/privacy:** question and answer texts never go to the journal; they live in wf state and the private state branch like queue texts.
8. **Linear:** no automatic sync; answers that change scope are recorded by Claude in the task comment as before.
9. **Hard intake:** chat answers arrive as owner messages (R.n); Claude closes the R.n as answered and calls `wf answer`.
10. **Not touched:** app code, Firestore, rules, vault, i18n of the product, roles (single owner), consents.

| Role          | Creates            | Sees          | Changes        | Consent | Without the addon          |
| ------------- | ------------------ | ------------- | -------------- | ------- | -------------------------- |
| Owner         | answers, dismisses | all questions | own answers    | n/a     | no widget: answers in chat |
| Claude (chat) | questions          | answers       | marks answered | n/a     | n/a                        |

## Open questions for the owner

1. Should an unanswered question be able to mark its item «waiting on you» automatically?
2. Option chips: Claude supplies up to four quick answers; OK, or free text only?
3. Answered questions: keep visible for the session, or hide at once?

## Screens inventory (for design step OQ.2)

Widget Tasks tab: no questions (block hidden) · one question collapsed · expanded with options · long text (wrap) · composer open for an answer · answered/muted list · many questions (scroll) · offline/outbox pending answer · Day and Night · multi-task switcher. Dashboard task view: same states + inline field. Copy-question result toast. Prompts to copy card unchanged.

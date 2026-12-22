# AI Usage Log

## Tools & Model Boundaries

- **Planning & review:** Claude (chat) was used for initial architecture planning, milestone breakdown, and reviewing edge cases.
- **Code generation & editing:** Antigravity (Gemini) was used for implementing modules, migrations, tests, eval scripts, and the `/ops` console.
- **Product runtime:** The application uses **Gemini 2.5 Flash** (`LLM_MODEL`, with `gemini-flash-lite-latest` fallback) **only** inside `understand.ts` when deterministic rules cannot classify a masked customer turn. All replies come from fixed templates; policy decisions are pure TypeScript.

---

## Timeline (21–23 Dec 2026)

| Date | Phase | Work Completed |
| :--- | :--- | :--- |
| **21 Dec** | Setup & TMS Exploration | Next.js + Prisma + Vitest scaffold; live TMS sandbox exploration (`docs/tms-observed.md`); `TmsClient` with retries, idempotency, and rate-limiter interface. |
| **22 Dec (AM)** | Schema, Intake & NLU | Postgres migrations on Neon; 1-page-overlap incremental intake; `language.ts`, `pii.ts`, `understand.ts` (rules + masked Gemini), `templates.ts` (4 languages). |
| **22 Dec (PM)** | Policy, Outbox, Eval & Ops | Pure `policy.ts`, transactional `outbox.ts`, `/chat/[conversationId]`, `/api/eval/*`, `extra_conversations.jsonl` (40), `eval.ts` (rules-only & hybrid), `/ops` console, brand config (`brands.ts`), SQL metrics bar. |
| **23 Dec** | Submission Docs & Final Checks | `README.md`, `ARCHITECTURE.md`, `docs/ai-usage-log.md`, final lint and production build verification. |

---

## What AI Got Wrong & How It Was Caught

1. **LLM computing `dayOffset`:** Initially Gemini returned `dayOffset` directly and occasionally miscounted weekdays. **Caught** during live `smoke-understand.ts` testing; fixed so Gemini only outputs `{ relativeDay | weekday | date }` and TypeScript computes `dayOffset` in IST.
2. **Network calls inside DB transactions:** Early `processCustomerMessage` ran Gemini/TMS calls inside `prisma.$transaction`, risking transaction timeouts. **Caught** during code review; restructured so `understand()` and `checkPincode()` run before the short DB transaction, and `runOutboxAction()` runs after commit.
3. **Openings sent to already-resolved AWBs & same-tick reminders:** `sendPendingOpenings` opened `INIT` conversations whose AWB was already `DONE`/`REATTEMPT_SCHEDULED`, and `runRemindersAndHandoffs` used `createdAt` instead of `openedAt` (reminding 20 conversations in the same tick they were opened). **Caught** by querying Neon row counts and timestamps after a live tick; fixed with `openedAt` migration + backfill and `ALREADY_RESOLVED` checks.
4. **Invented per-brand restrictions:** `brands.ts` initially added sample restrictions (`no rto`, `no prepaid`, `maxReattemptDays: 2`) not present in `docs/brief/`. **Caught** on review against the brief; moved restrictions to test-only configs and restored default outcomes for all brands in production.
5. **Inaccurate log summary during eval/tick checks:** One tick log showed `created=0` on pages 21–23 while the summary reported `created: 150`. **Caught** by checking `Shipment` counts in Neon before/after (`1154 -> 1304`) and adding a Vitest assertion that per-page log sums match `runIntake` totals.

---

## Verified Directly

- Live TMS sandbox responses (`docs/tms-observed.md`) and live Neon migrations/ticks (`npm run tick`).
- `npm test` (110 tests across 15 files, including 300-sample rules check and 32 end-to-end scenarios).
- `npm run eval` (rules-only: `282/300` / `27/40`; hybrid: `300/300` / `39/40`).
- `npm run lint`, `npm run typecheck`, and `npm run build`.

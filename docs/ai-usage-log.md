# AI Usage Log

## Tools & Model Boundaries

- **Planning & review:** Claude (chat) was used for initial architecture planning, milestone breakdown, and reviewing edge cases.
- **Code generation & editing:** Antigravity (Gemini) was used for implementing modules, migrations, tests, eval scripts, and the `/ops` console.
- **Product runtime:** The application uses **Gemini 2.5 Flash** (`LLM_MODEL`, with `gemini-flash-lite-latest` fallback) **only** inside `understand.ts` when deterministic rules cannot classify a masked customer turn. All replies come from fixed templates; policy decisions are pure TypeScript.

---

## Timeline (21–26 Dec 2026)

| Date | Phase | Work Completed |
| :--- | :--- | :--- |
| **21 Dec** | Setup & TMS Exploration | Next.js + Prisma + Vitest scaffold; live TMS sandbox exploration (`docs/tms-observed.md`); `TmsClient` with retries, idempotency, and rate-limiter interface. |
| **22 Dec (AM)** | Schema, Intake & NLU | Postgres migrations on Neon; 1-page-overlap incremental intake; `language.ts`, `pii.ts`, `understand.ts` (rules + masked Gemini), `templates.ts` (4 languages). |
| **22 Dec (PM)** | Policy, Outbox, Eval & Ops | Pure `policy.ts`, transactional `outbox.ts`, `/chat/[conversationId]`, `/api/eval/*`, `extra_conversations.jsonl` (40), `eval.ts` (rules-only & hybrid), `/ops` console, brand config (`brands.ts`), SQL metrics bar. |
| **23 Dec** | Submission Docs & Final Checks | `README.md`, `ARCHITECTURE.md`, `docs/ai-usage-log.md`, final lint and production build verification. |
| **24 Dec** | Deploy, Auth Fix, Late Replies & Ops Hardening | Deployed to Vercel (Singapore region, next to Neon) + `cron-job.org` (15-min schedule); fixed production login `22P02` error (`DOUBLE PRECISION` migration for `rate_limit_buckets.tokens`, migration column-type test, fail-open login); added late-reply handling (`too_late` / `NO_LONGER_ACTIONABLE` on `RTO*`/`DELIVERED`/`CANCELLED`, `HANDED_TO_OPS` on `SHIPMENT_STATUS_CHANGED`); scoped PII reveal to a single conversation; blocked manual ops actions (`409`) after a confirmed outcome; polished landing page and `icon.svg`. |
| **25 Dec** | Non-Blocking Cron Tick | Updated `/api/cron/tick` to return `202 {"accepted":true}` immediately and run `runCronTick` in Next.js `after()` with `maxDuration = 60`, plus an 8 s timeout and at most 1 retry for background TMS calls. |
| **26 Dec** | Prepaid Replay & Phone-Level Opt-Out | Fixed `setPaymentModePrepaid` replay check after sandbox testing showed the real TMS returns `payment_mode: "PREPAID_PENDING"` with a `payment_link` (added scenario 38); verified from Neon that zero outbound messages were sent to any phone after its `STOP` (test data reuses phones across shipments), and added `OptOut` phone-hash checks before every outbound message (scenarios 39–40). |

---

## What AI Got Wrong & How It Was Caught

1. **LLM computing `dayOffset`:** Initially Gemini returned `dayOffset` directly and occasionally miscounted weekdays. **Caught** during live `smoke-understand.ts` testing; fixed so Gemini only outputs `{ relativeDay | weekday | date }` and TypeScript computes `dayOffset` in IST.
2. **Network calls inside DB transactions:** Early `processCustomerMessage` ran Gemini/TMS calls inside `prisma.$transaction`, risking transaction timeouts. **Caught** during code review; restructured so `understand()` and `checkPincode()` run before the short DB transaction, and `runOutboxAction()` runs after commit.
3. **Openings sent to already-resolved AWBs & same-tick reminders:** `sendPendingOpenings` opened `INIT` conversations whose AWB was already `DONE`/`REATTEMPT_SCHEDULED`, and `runRemindersAndHandoffs` used `createdAt` instead of `openedAt` (reminding 20 conversations in the same tick they were opened). **Caught** by querying Neon row counts and timestamps after a live tick; fixed with `openedAt` migration + backfill and `ALREADY_RESOLVED` checks.
4. **Invented per-brand restrictions:** `brands.ts` initially added sample restrictions (`no rto`, `no prepaid`, `maxReattemptDays: 2`) not present in `docs/brief/`. **Caught** on review against the brief; moved restrictions to test-only configs and restored default outcomes for all brands in production.
5. **Inaccurate log summary during eval/tick checks:** One tick log showed `created=0` on pages 21–23 while the summary reported `created: 150`. **Caught** by checking `Shipment` counts in Neon before/after (`1154 -> 1304`) and adding a Vitest assertion that per-page log sums match `runIntake` totals.
6. **Fractional tokens written to an `INTEGER` column:** In production, the Postgres login rate limiter wrote fractional token counts (e.g. `3.578`) into `rate_limit_buckets.tokens`, triggering Postgres error `22P02` (`invalid input syntax for type integer`). **Caught** in Vercel logs; fixed with a `DOUBLE PRECISION` migration (`20261224121000_rate_limit_tokens_double_precision`), a test enforcing the migration column type against fractional writes, and fail-open error handling on login.
7. **Strict `payment_mode === "prepaid"` replay check:** On the judges' test data, a prepaid switch was wrongly marked `FAILED` on idempotent replay. **Caught** by calling `POST /v1/shipments/{awb}/payment-mode` twice on the sandbox tenant (`payment_mode: "PREPAID_PENDING"` + `payment_link`); updated `setPaymentModePrepaid` to accept `payment_link` present or `payment_mode` containing `prepaid`.

---

## Verified Directly

- Live TMS sandbox responses (`docs/tms-observed.md` and `payment-mode` replay), live Neon migrations (`prisma migrate deploy`), Neon `OptOut` audit, and local logout/login against Neon.
- `npm test` (135 tests across 16 files, including 300-sample rules check and 40 end-to-end scenarios).
- `npm run eval` (rules-only: `282/300` / `33/40` / `23/30`; hybrid: `300/300` / `40/40` / `30/30`).
- `npm run lint`, `npm run typecheck`, and `npm run build`.

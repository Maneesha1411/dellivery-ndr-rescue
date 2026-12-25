# Dellivery NDR Rescue

Automated multilingual NDR (Non-Delivery Report) resolution agent for **Dellivery** COD shipments across **English, Hinglish, Hindi, and Tamil**.  
Ingests open NDRs from the TMS, resolves slot re-attempts, address corrections, prepaid conversions, or RTOs via deterministic policy + template replies, and writes outcomes back to the TMS exactly once.  
Includes an authenticated `/ops` console for live triage, human takeover, PII-masked inspection, and SQL-backed metrics.

---

## Live Deployment & Access

- **App URL:** https://dellivery-ndr-rescue-one.vercel.app
- **Ops Console:** https://dellivery-ndr-rescue-one.vercel.app/ops
- **Hosting & Cron:** Serverless functions run in Vercel's Singapore region (same region as the Neon database), and `/api/cron/tick` runs every 15 minutes via `cron-job.org` (returns `202 {"accepted":true}` immediately and runs `runCronTick` in Next.js `after()` with `maxDuration = 60`, using an 8 s timeout and at most 1 retry for background TMS calls).

### Test logins

- **Ops console:** https://dellivery-ndr-rescue-one.vercel.app/ops
- **Username:** `ops`
- **Password:** `OAKsmQtbz1xjGicRI9Tl`

Demo-only credentials for the sandbox; not used anywhere else.

---

## Setup

### Prerequisites
- Node.js 20+ and npm
- PostgreSQL database (e.g., Neon)
- TMS Sandbox API key and Gemini API key

### Installation & Environment

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and fill in values:
   ```bash
   cp .env.example .env
   ```

| Variable | Description |
| :--- | :--- |
| `DATABASE_URL` | Pooled PostgreSQL connection string used by the Next.js app at runtime. |
| `DIRECT_URL` | Direct (non-pooled) PostgreSQL connection string used by Prisma migrations. |
| `TMS_BASE_URL` | Base URL of the Dellivery TMS API (`https://d2fx6o52qv8n2b.cloudfront.net`). |
| `TMS_API_KEY` | Bearer API key for the TMS sandbox tenant. |
| `GEMINI_API_KEY` | Google Gemini API key used only in `understand.ts` when rules cannot classify a turn. |
| `LLM_MODEL` | Primary Gemini model (`gemini-2.5-flash`). |
| `LLM_FALLBACK_MODEL` | Fallback Gemini model on 429/503 (`gemini-flash-lite-latest`). |
| `EVAL_HOOKS_ENABLED` | Set `"true"` to enable `/api/eval/conversations*` endpoints (`"false"` by default). |
| `CRON_SECRET` | Shared secret required in the `x-cron-secret` header for `POST /api/cron/tick`. |
| `OPS_USERNAME` | Username for `/ops` console login. |
| `OPS_PASSWORD` | Password for `/ops` console login. |
| `INR_PER_USD` | USD-to-INR conversion rate used for `LlmCall` cost accounting (default `85`). |
| `ENCRYPTION_KEY` | 32 random bytes, base64-encoded, used with AES-256-GCM to encrypt stored `TmsKey` rows. |
| `REMINDER_AFTER_MIN` | Minutes after opening before sending one reminder (default `30`). |
| `HANDOFF_AFTER_MIN` | Minutes after reminder before handing off to ops (default `120`). |
| `TICK_BUDGET_MS` | Total time budget in ms for a background cron tick (default `60000`). |
| `GO_LIVE_AT` | Optional ISO timestamp separating new NDRs from initial backlog (defaults to first intake time). |

3. **Get a TMS sandbox key:**
   ```bash
   curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants
   ```
4. **Generate `ENCRYPTION_KEY`:**
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```
5. **Apply database migrations:**
   ```bash
   npx prisma migrate deploy
   ```

---

## Commands

| Command | Purpose |
| :--- | :--- |
| `npm run dev` | Start the Next.js development server. |
| `npm test` | Run the Vitest unit, policy, rules, and scenario test suite (no network/DB). |
| `npm run eval -- --no-llm` | Run offline rules-only evaluation on `sample_conversations.jsonl` (300) and `extra_conversations.jsonl` (40). |
| `npm run eval -- --both --max-llm-calls 100` | Run both rules-only and hybrid (rules + Gemini) evaluations and write `docs/eval-results.md` / `docs/eval-report.md`. |
| `npm run tick` | Run one cron tick (`scripts/run-tick.ts`: intake → openings → reminders/handoffs → outbox). |
| `npm run lint` / `npm run typecheck` / `npm run build` | Lint, TypeScript typecheck, and production build. |

*Note: There is no database `seed` script; NDR data is ingested incrementally from the TMS via `npm run tick` or `POST /api/cron/tick`.*

---

## Eval HTTP Hooks

Enabled only when `EVAL_HOOKS_ENABLED=true` (returns `404` otherwise):

1. **`POST /api/eval/conversations`**
   - **Request:** `{ "awb": "DLV...", "tms_api_key": "..." }`
   - **Response:** `{ "conversation_id": "...", "messages": [{ "text": "..." }] }` (returns `messages: []` if the phone/shipment is opted out; reuses an existing active conversation for that AWB if present).
2. **`POST /api/eval/conversations/{id}/messages`**
   - **Request:** `{ "text": "Customer reply..." }`
   - **Response:** `{ "messages": [{ "text": "..." }] }` (acquires `pg_advisory_xact_lock` on `id`, runs understand → policy → transactional outbox enqueue → TMS write-back outside the transaction, then returns replies). Returns `messages: []` if opted out.

---

## Feature Status

| Milestone | Brief Requirement (Quoted from `docs/brief/client_brief.md`) | Status | Where in Code |
| :--- | :--- | :--- | :--- |
| **M1 Discovery** | Problem, constraints, success metrics, risks & week-1 plan | **Done** | [discovery.md](file:///c:/projects/dellivery-ndr-rescue/docs/discovery.md) |
| **M2 TMS client** | `"The TMS team gave you a sandbox. It is slow and sometimes fails. Do not break it, and never double-book a re-attempt: couriers get penalised."` | **Done** | [client.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/tms/client.ts), [rate-limiter.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/tms/rate-limiter.ts), [intake.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/intake.ts) |
| **M3 Conversation agent** | `"Reach every NDR customer within 30 minutes of the failed attempt, on chat, in their language."` / `"Fix what can be fixed: a new delivery slot, a corrected address, paying online instead of cash."` | **Done** | [language.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/language.ts), [understand.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/understand.ts), [policy.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/policy.ts), [templates.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/templates.ts) |
| **M4 Write-back + per-shipment timeline** | `"Write the outcome into the TMS so the courier app shows it on the next run."` | **Done** | [outbox.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/outbox/outbox.ts), [lifecycle.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/lifecycle.ts), `TimelineEvent` in [schema.prisma](file:///c:/projects/dellivery-ndr-rescue/prisma/schema.prisma) |
| **M5 Ops console** | `"Let the desk see everything and take over any conversation."` | **Partial** | [ops/page.tsx](file:///c:/projects/dellivery-ndr-rescue/src/app/ops/page.tsx), [ops/[conversationId]/page.tsx](file:///c:/projects/dellivery-ndr-rescue/src/app/ops/[conversationId]/page.tsx), [queries.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/ops/queries.ts) — `Re-attempt success` shows `n/a - needs delivery outcome from TMS` until post-attempt TMS delivery outcomes are polled. |
| **M6 Safety (PII masking, no promises, STOP)** | `"Legal: no customer phone numbers or addresses in third-party AI logs. Customers who say STOP must not be messaged again."` / `"Brands are touchy about promises. Nobody can promise refunds, discounts or free delivery."` | **Done** | [pii.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/pii.ts), [policy.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/policy.ts), [templates.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/templates.ts), `OptOut` table |
| **G1 Eval harness + ₹ cost** | Evaluation accuracy & INR cost per rescued shipment (`kickoff_transcript.md`) | **Done** | [runner.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/eval/runner.ts), [eval.ts](file:///c:/projects/dellivery-ndr-rescue/scripts/eval.ts), `LlmCall` table, [eval-results.md](file:///c:/projects/dellivery-ndr-rescue/docs/eval-results.md) |
| **G2 Per-brand config** | Brand support contacts, allowed outcomes, max re-attempt days | **Done** | [brands.ts](file:///c:/projects/dellivery-ndr-rescue/src/config/brands.ts), [brands/page.tsx](file:///c:/projects/dellivery-ndr-rescue/src/app/ops/brands/page.tsx) |
| **Bonus: Voice call** | — | **Not done** | — |
| **Bonus: Pincode serviceability** | Validate pincode before address write-back (`GET /v1/pincodes/{pincode}`) + timeline logging | **Done** | [client.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/tms/client.ts), [handle-turn.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/handle-turn.ts) (`PINCODE_CHECKED`), [policy.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/policy.ts) (`PINCODE_REJECTED`) |
| **Bonus: Tamil + Hindi script replies** | Native Tamil and Devanagari Hindi replies | **Done** | [language.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/language.ts), [templates.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/templates.ts), [templates.test.ts](file:///c:/projects/dellivery-ndr-rescue/tests/templates.test.ts) |
| **Supporting (not M5)** | Eval HTTP hooks & customer web chat | **Done** | [conversation-service.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/conversation-service.ts), [eval/conversations](file:///c:/projects/dellivery-ndr-rescue/src/app/api/eval/conversations/route.ts), [chat/[conversationId]](file:///c:/projects/dellivery-ndr-rescue/src/app/chat/[conversationId]/page.tsx) |

---

## Latest Evaluation Numbers

From [eval-results.md](file:///c:/projects/dellivery-ndr-rescue/docs/eval-results.md) and [eval-report.md](file:///c:/projects/dellivery-ndr-rescue/docs/eval-report.md):

| Dataset | Mode | Passed / Total | Accuracy | LLM Unavailable | LLM Calls / Conv | ₹ / Conv | ₹ / Rescued |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `sample_conversations (300)` | rules-only | 282/300 | 94% | 0 | 0 | ₹0.0000 | ₹0.0000 |
| `sample_conversations (300)` | hybrid | 300/300 | 100% | 0 | 0.063 | ₹0.0002 | ₹0.0003 |
| `extra_conversations (40)` | rules-only | 33/40 | 82.5% | 0 | 0 | ₹0.0000 | ₹0.0000 |
| `extra_conversations (40)` | hybrid | 40/40 | 100% | 0 | 0.25 | ₹0.0008 | ₹0.0013 |
| `holdout_conversations (30)` | rules-only | 23/30 | 76.67% | 0 | 0 | ₹0.0000 | ₹0.0000 |
| `holdout_conversations (30)` | hybrid | 30/30 | 100% | 0 | 0.30 | ₹0.0009 | ₹0.0012 |

---

## Known Limitations

- **`EXTRA033` (`hinglish`):** `"Aaj kal bahut thand hai yaar"` is classified by Gemini as `unclear` instead of `off_topic` (safe fallback, zero TMS writes).
- **Re-attempt delivery success:** Shows `n/a - needs delivery outcome from TMS` in `/ops` because the pilot does not yet poll final delivery outcomes after scheduled re-attempts.
- **Openings throughput:** At 20 openings per tick (capped by the 30 req/min TMS rate limit with 10 tokens reserved for live turns), sending initial openings for all 2,000 open NDRs takes several hours (~14 hours at 10-minute cron intervals, or ~100 minutes at 1-minute intervals) because `GET /v1/ndr` does not include `opted_out`.
- **Free-tier hosting limits:** Gemini free-tier rate limits (`429`/`503`) and serverless function timeouts require background batch limits (`60s` tick budget) and rule-first NLU.

---

## Reading the live metrics (sandbox)

- **No inbound customer replies:** In the sandbox, real customers do not reply to automated openings, so contacted conversations follow the designed timeout path (one reminder after 30 minutes, then handoff to ops after 120 minutes) — which is why **Needs attention** grows over time.
- **All 2,000 NDRs are backlog:** The sandbox NDRs were seeded at once before go-live, so they count under **Backlog at go-live** and the **New NDRs since go-live (`≤ 30 min`)** metric shows `n/a` until new post-go-live NDRs arrive.
- **Median resolve time:** Reflects manual/eval test chats, including conversations answered hours or days after their initial opening.

In production, these metrics reflect real-time customer replies and incoming NDR events.

---

## AI Usage Log

See [docs/ai-usage-log.md](file:///c:/projects/dellivery-ndr-rescue/docs/ai-usage-log.md).

# Dellivery NDR Rescue

Automated multilingual NDR (Non-Delivery Report) resolution agent for **Dellivery** COD shipments across **English, Hinglish, Hindi, and Tamil**.  
Ingests open NDRs from the TMS, resolves slot re-attempts, address corrections, prepaid conversions, or RTOs via deterministic policy + template replies, and writes outcomes back to the TMS exactly once.  
Includes an authenticated `/ops` console for live triage, human takeover, PII-masked inspection, and SQL-backed metrics.

---

## Live Deployment & Access

- **App URL:** `LIVE_URL` *(placeholder — fill after deploy)*
- **Ops Console:** `LIVE_URL/ops`
- **Ops Login:** username `ops` | password: *see submission form*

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

| Milestone | Scope | Status | Where in Code |
| :--- | :--- | :--- | :--- |
| **M1** | TMS client, retries, idempotency, Postgres token bucket | **Done** | [client.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/tms/client.ts), [rate-limiter.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/tms/rate-limiter.ts) |
| **M2** | Prisma schema, incremental 1-page-overlap intake, `/api/cron/tick` | **Done** | [schema.prisma](file:///c:/projects/dellivery-ndr-rescue/prisma/schema.prisma), [intake.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/intake.ts) |
| **M3** | Language detection, PII masking, rules + Gemini NLU, templates | **Done** | [language.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/language.ts), [pii.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/pii.ts), [understand.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/understand.ts), [templates.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/templates.ts) |
| **M4** | Pure policy state machine, transactional outbox, reminders/handoffs | **Done** | [policy.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/policy.ts), [outbox.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/outbox/outbox.ts), [lifecycle.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/lifecycle.ts) |
| **M5** | Eval hooks, `/chat/[conversationId]` web chat, automated eval & scenarios | **Partial** | [conversation-service.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/conversation-service.ts), [eval.ts](file:///c:/projects/dellivery-ndr-rescue/scripts/eval.ts) — offline eval is complete; `--online` assumes `POST /v1/sandbox/ndr` which is not in `docs/brief/` and was not run. |
| **M6** | `/ops` console, login rate limit, takeover, manual actions, SQL metrics | **Partial** | [ops/page.tsx](file:///c:/projects/dellivery-ndr-rescue/src/app/ops/page.tsx), [queries.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/ops/queries.ts) — `Re-attempt success` shows `n/a` until post-attempt TMS delivery outcomes are polled. |
| **G1** | Priority rate-limit lanes (10 interactive tokens reserved) + 60s tick budget | **Done** | [rate-limiter.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/tms/rate-limiter.ts), [cron-tick.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/cron-tick.ts) |
| **G2** | Zod-validated per-brand config + read-only `/ops/brands` | **Done** | [brands.ts](file:///c:/projects/dellivery-ndr-rescue/src/config/brands.ts), [brands/page.tsx](file:///c:/projects/dellivery-ndr-rescue/src/app/ops/brands/page.tsx) |

---

## Latest Evaluation Numbers

From [eval-results.md](file:///c:/projects/dellivery-ndr-rescue/docs/eval-results.md) and [eval-report.md](file:///c:/projects/dellivery-ndr-rescue/docs/eval-report.md):

| Dataset | Mode | Passed / Total | Accuracy | LLM Calls / Conv | ₹ / Conv | ₹ / Rescued |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `sample_conversations (300)` | rules-only | 282/300 | 94% | 0 | ₹0.0000 | ₹0.0000 |
| `sample_conversations (300)` | hybrid | 300/300 | 100% | 0.06 | ₹0.0002 | ₹0.0003 |
| `extra_conversations (40)` | rules-only | 27/40 | 67.5% | 0 | ₹0.0000 | ₹0.0000 |
| `extra_conversations (40)` | hybrid | 39/40 | 97.5% | 0.475 | ₹0.0015 | ₹0.0027 |

---

## Known Limitations

- **`EXTRA033` (`hinglish`):** `"Aaj kal bahut thand hai yaar"` is classified by Gemini as `unclear` instead of `off_topic` (safe fallback, zero TMS writes).
- **Re-attempt delivery success:** Shows `n/a - needs delivery outcome from TMS` in `/ops` because the pilot does not yet poll final delivery outcomes after scheduled re-attempts.
- **Openings throughput:** At 20 openings per tick (capped by the 30 req/min TMS rate limit with 10 tokens reserved for live turns), sending initial openings for all 2,000 open NDRs takes several hours (~14 hours at 10-minute cron intervals, or ~100 minutes at 1-minute intervals) because `GET /v1/ndr` does not include `opted_out`.
- **Free-tier hosting limits:** Gemini free-tier rate limits (`429`/`503`) and serverless function timeouts require background batch limits (`60s` tick budget) and rule-first NLU.

---

## AI Usage Log

See [docs/ai-usage-log.md](file:///c:/projects/dellivery-ndr-rescue/docs/ai-usage-log.md).

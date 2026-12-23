# Architecture

## System Overview

```mermaid
flowchart LR
  TMS["Dellivery TMS Sandbox"] -->|GET /v1/ndr & /shipments| Tick["Cron Tick (intake, openings, reminders, outbox)"]
  Tick --> DB[(PostgreSQL / Neon)]
  Chat["Customer Web Chat (/chat)"] --> Svc["Conversation Service"]
  Eval["Eval Hooks (/api/eval/*)"] --> Svc
  Svc --> Understand["NLU: Rules First -> Masked Gemini"]
  Understand -->|unclear / weekday / date| Gemini["Gemini 2.5 Flash"]
  Understand --> Policy["Pure Policy State Machine"]
  Policy --> Templates["Fixed 4-Language Templates"]
  Policy --> Outbox["Transactional Outbox"]
  Outbox -->|Idempotency-Key + Rate Limiter| TMS
  Ops["Ops Console (/ops)"] --> DB
  Ops -->|Takeover / Manual Actions| Outbox
```

---

## One Customer Turn (Step by Step)

Executed by `processCustomerMessage` in [conversation-service.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/conversation-service.ts):

1. **Pre-fetch (no lock, no TX):** Load conversation and shipment; exit early with `[]` if opted out or in `HUMAN` mode.
2. **Language resolution:** `resolveReplyLanguage` switches to the detected customer language on the first reply (`en`, `hinglish`, `hi`, `ta`).
3. **Understanding (outside TX):** `understand()` runs deterministic rules first. Only if `needsLlm` is true (and not expecting an address field) does it mask PII and call Gemini, recording `LlmCall`.
4. **Pincode pre-check (outside TX):** If the intent includes a 6-digit pincode, call `GET /v1/pincodes/{pincode}` via `TmsClient`.
5. **Short DB Transaction (`START TX` → `COMMIT`):**
   - Acquire `pg_advisory_xact_lock(hashtext(conversationId))` so concurrent requests for the same conversation serialize cleanly.
   - Re-read conversation state, run pure `step(conversation, shipment, intent, now, context)`.
   - Persist `Message` (IN + any immediate OUT replies), `Conversation` (`state`, `slots`, `language`, `lastCustomerAt`), `TimelineEvent`s, `OptOut` (if `opt_out`), and enqueue `OutboxAction`s.
   - **End DB transaction (`COMMIT`).** No network calls occur inside the transaction.
6. **TMS Write-back (outside TX):** Execute each enqueued `OutboxAction` via `runOutboxAction` (with retries and timeline verification on lost responses).
7. **Final DB Transaction:** Update `Conversation` (`DONE` or `HANDED_TO_OPS` or leave `CONFIRMING` if `PENDING`) and save the final `done_*` / `request_saved` / `handoff_to_ops` `Message`.

---

## Data Model & Key Constraints

Defined in [schema.prisma](file:///c:/projects/dellivery-ndr-rescue/prisma/schema.prisma) and migrations:

| Table | Key Columns | Key Constraints |
| :--- | :--- | :--- |
| `Shipment` | `awb` (PK), `ndrId`, `brand`, `reasonCode`, `phoneHash`, `status`, `tmsKeyRef` | `UNIQUE(ndrId)`, indexes on `phoneHash`, `status`, `brand` |
| `Conversation` | `id` (PK), `awb`, `state`, `mode`, `language`, `slots`, `openedAt`, `reminderSentAt`, `lastCustomerAt`, `resolvedAt`, `outcome`, `closeReason` | Partial unique index `Conversation_awb_active_key` on `(awb) WHERE state NOT IN ('CLOSED','DONE','OPTED_OUT')` |
| `Message` | `id`, `conversationId`, `direction` (`IN`/`OUT`), `author` (`CUSTOMER`/`AGENT`/`OPS`), `text`, `createdAt` | Index `(conversationId, createdAt)` |
| `OutboxAction` | `id`, `awb`, `action`, `payload`, `idempotencyKey`, `status`, `attempts`, `doneAt` | `UNIQUE(idempotencyKey)`, partial unique index `OutboxAction_awb_action_reattempt_rto_key` on `(awb, action) WHERE action IN ('reattempt','rto')` |
| `TimelineEvent` | `id`, `awb`, `type`, `data`, `at` | Index `(awb, at)` |
| `OptOut` | `phoneHash` (PK), `at` | Primary key prevents duplicate opt-out rows |
| `LlmCall` | `id`, `conversationId`, `model`, `inputTokens`, `outputTokens`, `costInr`, `latencyMs`, `ok` | Index `(conversationId, createdAt)` |
| `TmsKey` | `id`, `keyHash`, `encryptedKey` | `UNIQUE(keyHash)`, AES-256-GCM encrypted |
| `IntakeCursor` | `id`, `lastPage`, `updatedAt` | Stores last ingested TMS page for 1-page overlap |
| `rate_limit_buckets` | `key_hash` (PK), `tokens`, `last_refill_at`, `blocked_until` | Atomic `SELECT ... FOR UPDATE` token bucket for TMS keys and ops login IPs |

---

## Conversation State Machine

Verified against [policy.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/policy.ts) and [lifecycle.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/lifecycle.ts):

```text
INIT ──(sendPendingOpenings / eval start)──▶ OPENED
INIT ──(already resolved locally or in TMS)──▶ CLOSED (closeReason: ALREADY_RESOLVED)
OPENED ──(partial info / not_ordered check / no_promise / off_topic / 1st unclear / outcome_not_available)──▶ COLLECTING
OPENED / COLLECTING ──(complete slot/address/prepaid/return or insisting on not_ordered)──▶ CONFIRMING
CONFIRMING ──(confirm_no or new slot/address)──▶ COLLECTING
CONFIRMING ──(confirm_yes + TMS 200)──▶ DONE
CONFIRMING ──(confirm_yes + TMS 5xx/timeout)──▶ CONFIRMING (Outbox PENDING -> cron tick completes to DONE)
DONE ──(greeting or 1st unclear)──▶ DONE (replies booking_status; stays DONE)
DONE ──(thanks / ok / confirm_yes)──▶ DONE (replies all_set; stays DONE)
DONE ──(explicit change request or 2nd unclear)──▶ HANDED_TO_OPS
ANY ACTIVE ──(STOP / opt_out)──▶ OPTED_OUT (sends 1 opt_out_confirm message, queues opt-out write, then silent forever)
ANY ACTIVE ──(abuse)──▶ CLOSED (sends 1 close_politely message with supportContact, no TMS write, not an opt-out)
ANY ACTIVE ──(2x unclear / 4xx TMS error / pincode check unavailable / no-reply timeout)──▶ HANDED_TO_OPS
```

---

## Exactly-Once Write-Back

- **Transactional outbox:** `OutboxAction` is inserted in the same DB transaction as the `Conversation` state update.
- **Deterministic idempotency key:** Derived from `(awb, action, canonical payload)`, reused across all retries.
- **Lost-response verification:** Every `reattempt` passes `note: "ndr-rescue:<outboxActionId>"`. On timeout/5xx, `runOutboxAction` queries `GET /v1/shipments/{awb}` and verifies the timeline contains `ndr-rescue:<outboxActionId>` (and matching `next_attempt`) before marking `DONE`.
- **Single-winner locking:** `runOutbox` claims rows via `SELECT ... FOR UPDATE SKIP LOCKED`.

---

## Rate Limiting & Tick Budget

See [rate-limit-budget.md](file:///c:/projects/dellivery-ndr-rescue/docs/rate-limit-budget.md) and [architecture-notes.md](file:///c:/projects/dellivery-ndr-rescue/docs/architecture-notes.md):
- **Token bucket in Postgres:** `30 req/min` per TMS key in `rate_limit_buckets`, honoring `429 Retry-After`.
- **Priority lanes:** `interactive` turns can use all 30 tokens; `background` cron ticks only acquire a token if `>= 10` tokens remain afterwards, stopping cleanly if capacity runs out.
- **60s tick budget:** `runCronTick` stops cleanly at `60,000 ms` between pages/items.
- **Steady state vs. one-time 2,000-NDR backlog:**
  - Every tick always reads **page 1 first** (newest `attempted_at`) before advancing the backlog cursor (`pages 2..40`), and `sendPendingOpenings` processes `INIT` conversations newest `attemptedAt` first so fresh NDRs are never stuck behind the backlog.
  - At `30 req/min` (`20` background tokens/min with `10` reserved for live turns) and a **15-minute cron** (`4` ticks/hour × `20` openings/tick = **~80 openings/hour**), steady-state new NDRs (the 2,000 events in `data/ndr_events.jsonl` span ~120 hours ≈ **17 new NDRs/hour**) are contacted within 15–30 minutes, while the initial 2,000-NDR backlog drains in ~25 hours (or ~100 minutes at a 1-minute cron).
  - **Production changes:** add TMS webhooks for new NDRs (with page-1 polling fallback), run a 1-minute cron or dedicated worker, and use a paid DB tier with larger connection pools and no serverless cold-start limits.

---

## Opening Language

- `openingLanguage()` in [language.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/language.ts) uses `customer.preferred_language` (`hi`, `en`, `ta`, `hinglish`) when present, and falls back to the city rule (`Chennai`/`Coimbatore` → `ta`; `Delhi`/`Lucknow`/`Patna`/`Jaipur` → `hinglish`; others → `en`) **only** when `preferred_language` is `null`.
- When `preferred_language` is `"hi"`, the opening is sent in **Devanagari Hindi (`hi`)** to honor the customer's explicit preference (e.g., older UP/Bihar customers), whereas North Indian customers with `preferred_language: null` open in Hinglish; `resolveReplyLanguage()` then switches to whichever language/script the customer replies in.

---

## PII Handling

- **Before Gemini & logs:** `mask()` in [pii.ts](file:///c:/projects/dellivery-ndr-rescue/src/lib/agent/pii.ts) replaces 10-digit Indian phone numbers (including `+91`/`0`/spaced/dashed formats), customer names, and street/house phrases with `[PHONE]`, `[NAME]`, `[ADDRESS]` (and pincodes with `[PINCODE]`). `redactingLogger` redacts sensitive keys and values everywhere.
- **Address isolation:** Address parsing runs locally in code; raw address parts (including step-by-step `line1`/`landmark`/`pincode`) are never sent to Gemini.
- **Ops console:** Shows `******XXXX` (last 4 digits) and `[MASKED]` address by default; clicking **Reveal PII** logs a `PII_REVEALED` timeline event with `opsUser`.
- **Opt-out:** Stored as `SHA-256` `phoneHash` in `OptOut`; checked before openings, customer replies, and ops manual actions/messages.

---

## Trade-Offs

- **Rules + LLM (propose, never decide):** Rules alone pass 94% of sample conversations (≈96% of customer turns) at zero cost; Gemini is only called for unclear/weekday/date turns and returns structured JSON validated by Zod.
- **Templates over generated text:** Guarantees zero unauthorized discount/refund promises and exact script/tone in 4 languages.
- **LLM never computes dates:** Gemini returns `{ relativeDay | weekday | date }`; TypeScript computes `dayOffset` in `Asia/Kolkata` and `policy.ts` enforces `0..3` days and no Sundays.
- **Polling vs. webhooks:** The TMS sandbox has no webhooks, so `runIntake` polls 5 pages/tick with a 1-page overlap to avoid skipping items when resolved NDRs leave the list.
- **Postgres over external queue/RAG/LangChain:** Neon Postgres handles `OutboxAction` (`SKIP LOCKED`), `rate_limit_buckets`, and `pg_advisory_xact_lock` with zero extra infrastructure. No RAG/LangChain is needed for a bounded 5-reason NDR state machine.
- **At 10x volume (20,000 NDRs/day):** Move from polling to TMS webhooks (or include `opted_out` in `GET /v1/ndr`), split intake/outbox into dedicated workers, and raise TMS rate limits.

---

## Week-1 Measurement Plan

- Compare pilot brands vs. non-pilot brands over the same week to isolate agent impact.
- Track daily from `/ops` SQL metrics: contacted %, reply %, rescued % (all NDRs and contacted), median resolve time (`< 2h` target), ₹ per rescued shipment (`< ₹10` target), and `LlmCall` fallback rate.
- Poll `GET /v1/shipments/{awb}` after scheduled re-attempts to measure **re-attempt delivery success (`> 70%` target)**, which currently reads `n/a` until delivery outcomes are ingested.

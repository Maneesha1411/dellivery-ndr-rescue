# Dellivery NDR Rescue Pilot — Discovery Summary

**Date:** 2026-12-22  
**Sources:** `docs/brief/client_brief.md`, `docs/brief/kickoff_transcript.md`, `docs/tms-observed.md`

---

## 1. Users & Stakeholders

| Role | Who they are | Primary need in the pilot |
| :--- | :--- | :--- |
| **Customer** | End buyer (COD consignee) | Fast, clear chat outreach in their language (Hinglish, Hindi, Tamil, English) to pick a new delivery slot, fix an address, switch to prepaid, or cancel/opt out. |
| **NDR Desk Agent** | 40-person ops team in Gurugram (led by Fatima) | Live visibility into every conversation, clear status/timeline, and one-click takeover when customers don't respond, get abusive, or need manual help. |
| **Ops Head** | Ritu Malhotra, Head of Last-Mile Operations | Reduce RTOs, track rescued shipments and resolution speed, and keep cost per rescued shipment under INR 10. |
| **Courier** | Last-mile delivery executive | Accurate next-attempt slot/address/payment updates in the courier app with **zero duplicate bookings** (couriers are penalized for double-booked runs). |
| **Brand** | D2C / e-commerce shipper (e.g., Wakefit) | Lower RTO freight loss (INR 150–200 per RTO) and strict adherence to brand rules (no unauthorized discounts, refunds, or free-delivery promises). |

---

## 2. Current Process & Baseline Numbers

- **NDR rate:** ~18% of COD shipments fail on the first delivery attempt.
- **Manual outreach:** The 40-person Gurugram NDR desk calls customers from a spreadsheet.
- **Reach rate:** ~35% of NDR customers are reached, often after the courier has already marked the shipment for Return-to-Origin (RTO).
- **RTO rate & cost:** 31% RTO rate on pilot brands; each RTO costs the brand **INR 150–200** in two-way freight, driving brand churn.

---

## 3. Pilot Success Metrics (4-Week Target)

| Metric | Baseline | Pilot Target |
| :--- | :--- | :--- |
| **RTO rate (pilot brands)** | 31% | **< 24%** |
| **Re-attempt success rate** | — | **> 70%** |
| **Median time to resolve** | Often after RTO cutoff | **< 2 hours** (first outreach within **30 min** of NDR) |
| **Cost per rescued shipment** | Manual desk labor | **< INR 10** (LLM + infra cost per rescue) |

**Metric definitions** (all computed from our database and the TMS):
- **Rescued:** Shipment where a re-attempt is booked, address is fixed, or payment is switched to prepaid.
- **Rescued %:** `rescued / NDRs contacted`.
- **Re-attempt success:** Delivered on the re-attempt, read from the TMS shipment status.

---

## 4. Scope

### In-Scope (Pilot)
- **NDR ingestion:** Incremental polling of `GET /v1/ndr?status=open&page=1&per_page=50` (5 pages per tick, since 2,000 open NDRs = 40 pages exceeds the 30 req/min limit) plus optional webhook ingestion (polling as source of truth since webhooks drop events).
- **Automated multilingual chat:** Reach customers within 30 minutes in English, Hinglish (Roman script), Hindi (Devanagari), or Tamil.
- **Supported resolutions & TMS writes:**
  - Book re-attempt (`POST /v1/shipments/{awb}/reattempt`) with date + slot (`morning`, `afternoon`, `evening`).
  - Update delivery address (`POST /v1/shipments/{awb}/address` with house/line1, landmark, city, pincode) after validating serviceability via `GET /v1/pincodes/{pincode}`.
  - Switch COD to prepaid (`POST /v1/shipments/{awb}/payment-mode`, `{"mode": "prepaid"}`) so TMS issues a payment link.
  - Mark RTO (`POST /v1/shipments/{awb}/rto`) when customer insists they never ordered OR says they no longer want it.
  - Opt out (`POST /v1/shipments/{awb}/opt-out`) only on a clear request to stop messages (`STOP`, `stop sending`, `band karo`).
- **Ops console:** View all conversations, shipment/NDR context, cost metrics, and manually take over any thread.
- **Reminder & handoff:** Send at most one reminder (`REMINDER_AFTER_MIN=30`), then hand off to the NDR desk (`HANDOFF_AFTER_MIN=120`).

### Out-of-Scope (Pilot)
- Outbound voice calling / IVR.
- Issuing refunds, discounts, promo codes, or shipping waivers.
- Modifying courier run allocation outside the documented TMS endpoints.
- *Assumption:* Multi-brand custom SLA routing and WhatsApp Business API template approval flows beyond the pilot chat interface (simulated/web chat in pilot).

---

## 5. Hard Constraints

1. **No double booking:** Every TMS write must include a deterministic `Idempotency-Key` header. *Observed:* TMS returns `idempotent-replay: true` with the first response even if the payload changes for the same key, so keys must be unique per distinct action/payload.
2. **Read-back confirmation:** Every TMS write happens only after the customer confirms a read-back; changing a booking after confirmation is handed to ops.
3. **PII protection:** Never send customer phone numbers, names, or street addresses to third-party AI APIs/logs.
4. **STOP / Opt-out vs. abuse:** Only a clear request to stop messages (`STOP`, `stop sending`, `band karo`) triggers `POST /v1/shipments/{awb}/opt-out` and permanent silence. Phrases like `"stop wasting my time"` are treated as abuse and get a polite close, not an opt-out.
5. **No unauthorized promises:** Never promise refunds, discounts, or free delivery.
6. **Re-attempt date & slot rules:** Dates must be **today to 3 days ahead (IST)** (observed `422 BAD_DATE` outside `today..+3`); **no Sundays** comes from TMS docs and is not yet observed (will be verified on Dec 24). Slots: `morning`, `afternoon`, `evening`.
7. **Anti-spam & tone:** Maximum one reminder before human handoff; end politely on abusive messages; mark RTO without arguing if customer insists they never ordered or no longer want it.

---

## 6. Risks & Mitigations

| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| **Free Gemini tier data usage** | Free-tier Gemini API prompts may be used by Google to improve models, risking PII exposure. | **Mask all PII before any LLM call** (replace names, phones, addresses with tokens/placeholders); raw PII is kept only in our database and sent only to the TMS; only the stored TMS keys are encrypted. |
| **LLM outages & 503s on free tier** | Observed during setup; can stall conversations mid-flow. | Run deterministic rules/templates first, fall back to `LLM_FALLBACK_MODEL`, and hand to ops on repeated failure. |
| **Wrong reschedule** | Customer misheard/misread or model misunderstood slot/date/address. | Require explicit read-back confirmation before any TMS write, keep a per-shipment timeline audit, and let ops correct bookings after confirmation. |
| **Flaky & rate-limited TMS** | Random 5xx errors, dropped webhooks, and a **30 req/min** cap (`429` + `Retry-After`, observed `Retry-After: 7`). | Incremental polling (5 pages/tick) as primary sync; retry 5xx with backoff; honor `Retry-After` on 429; transactional outbox + deterministic `Idempotency-Key`. |
| **Mixed-language customers** | Customers reply in Hinglish (Roman), Hindi (Devanagari), or Tamil; TMS `customer.preferred_language` is often `null`. | Detect script/language per turn, normalize/mask before LLM understanding, and reply in the customer's detected language. |
| **Invalid pincodes / incomplete addresses** | Customers frequently give unserviceable pincodes or omit house number/landmark. | Require line1/house number, landmark, and pincode; validate via `GET /v1/pincodes/{pincode}` (`valid && serviceable`) before `POST .../address`. |
| **Cost overrun (> INR 10/rescue)** | Excessive LLM tokens or fallback loops could exceed budget. | Use deterministic templates/state machine where possible, `gemini-2.5-flash` / `gemini-flash-lite-latest`, and track per-conversation token cost in INR. |

---

## 7. Week 1 Rollout Measurements

In week 1 of a live rollout, we would track daily:
1. **Funnel & reach:** % of open NDRs messaged within 30 min, customer reply rate, reminder-to-reply lift, and handoff rate.
2. **Resolution mix & accuracy:** Breakdown of outcomes (reattempt, address fix, prepaid switch, RTO, opt-out, handoff) and % of TMS writes accepted on first try vs. `422`/`5xx`/`429`.
3. **Courier & RTO outcomes:** Re-attempt delivery success rate (> 70% target) and early RTO trajectory vs. 31% baseline, **comparing pilot brands against non-pilot brands over the same week** to isolate the agent's impact.
4. **Latency & reliability:** Median time to resolve (< 2 hr target), TMS polling lag, outbox retry queue depth, and zero duplicate-booking incidents.
5. **Unit economics & safety:** Cost per rescued shipment in INR (< INR 10 target), zero PII leaks in LLM logs (*verified by automated masking tests*), and zero post-`STOP` messages.

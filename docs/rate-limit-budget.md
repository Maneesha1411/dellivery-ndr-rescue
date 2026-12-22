# Rate-Limit Budget (TMS Sandbox)

- **Per-key limit:** 30 requests/minute (`rate_limit_buckets` token bucket in Postgres).
- **Priority lanes:**
  - `interactive` (live customer turns & their TMS writes): waits for a token when needed; **10 tokens/min** are reserved for interactive turns.
  - `background` (cron tick: intake, opening `opted_out` checks, outbox retries): only acquires a token if at least 10 tokens would remain afterwards; otherwise returns "no capacity" immediately and defers remaining work to the next tick.
- **Worst-case TMS calls per cron tick (with `sendPendingOpenings` limit = 20):**
  - `runIntake`: up to **5** calls (`GET /v1/ndr`)
  - `sendPendingOpenings`: up to **20** calls (`GET /v1/shipments/{awb}`)
  - `runOutbox`: up to **20** write calls (**40** if every write hits `TmsUnavailableError` and checks `GET /v1/shipments/{awb}`)
  - **Total:** **45** calls normally (**65** worst case), bounded by the **60-second** tick time budget and the background capacity guard.
- **Pilot trade-off:** Checking `opted_out` via `GET /v1/shipments/{awb}` at 20 openings/tick (~20 background req/min) means opening messages for all 2,000 open NDRs take several hours. This is acceptable for a pilot; in production, the TMS should include `opted_out` directly in `GET /v1/ndr` or emit reliable webhooks.

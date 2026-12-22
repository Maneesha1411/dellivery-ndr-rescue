# Architecture Notes

## Week-1 Measurement: Re-attempt Delivery Success
- `/ops` currently displays `n/a - needs delivery outcome from TMS` for **Re-attempt success** (target `> 70%`) because our local database records the confirmed re-attempt booking (`OutboxAction`), not the courier's final delivery outcome on the re-attempt date.
- In week 1 of rollout, we will poll `GET /v1/shipments/{awb}` after scheduled re-attempt slots (or ingest TMS delivery webhooks) to record whether the re-attempt was delivered vs. failed/RTO.

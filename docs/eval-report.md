# Evaluation Results Summary

| Dataset | Mode | Passed / Total | Accuracy | LLM Calls / Conv | ₹ / Conv | ₹ / Rescued |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| holdout_conversations.jsonl | rules-only | 17/30 | 56.67% | 0 | ₹0.0000 | ₹0.0000 |
| holdout_conversations.jsonl | hybrid | 29/30 | 96.67% | 0.633 | ₹0.0021 | ₹0.0027 |

# Evaluation Report

Generated: 2026-12-22T20:39:01.326Z

### holdout_conversations.jsonl (rules-only)

- **Overall accuracy:** 17/30 (**56.67%**)
- **Rescued (DONE) count:** 17
- **LLM calls:** 0 total (0 per conversation)
- **Cost:** ₹0.0000 total | ₹0.0000 per conversation | ₹0.0000 per rescued shipment

#### Accuracy by Action

| Action | Passed | Total | Accuracy |
| :--- | ---: | ---: | ---: |
| address_update | 4 | 5 | 80.0% |
| close_politely | 2 | 2 | 100.0% |
| opt_out | 2 | 2 | 100.0% |
| prepaid | 2 | 4 | 50.0% |
| reattempt | 1 | 7 | 14.3% |
| redirect | 0 | 2 | 0.0% |
| rto | 6 | 8 | 75.0% |

#### Accuracy by Language

| Language | Passed | Total | Accuracy |
| :--- | ---: | ---: | ---: |
| en | 3 | 11 | 27.3% |
| hi | 3 | 5 | 60.0% |
| hinglish | 7 | 9 | 77.8% |
| ta | 4 | 5 | 80.0% |

#### Confusion Table (Gold \ Predicted)

| Gold \ Predicted | address_update | close_politely | handed_to_ops | opt_out | prepaid | reattempt | rto | unclear |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| address_update | 5 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| close_politely | 0 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |
| opt_out | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| prepaid | 0 | 0 | 1 | 0 | 2 | 0 | 0 | 1 |
| reattempt | 0 | 0 | 0 | 0 | 0 | 4 | 0 | 3 |
| redirect | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 |
| rto | 0 | 0 | 0 | 0 | 0 | 0 | 6 | 2 |

#### Failures (13)

| Conversation ID | Language | Gold | Predicted | Reason |
| :--- | :--- | :--- | :--- | :--- |
| HOLD001 | en | reattempt | unclear | action mismatch: expected reattempt, got unclear |
| HOLD002 | hinglish | reattempt | unclear | action mismatch: expected reattempt, got unclear |
| HOLD003 | hi | reattempt | reattempt | day_offset mismatch: expected 3, got 1 |
| HOLD004 | ta | reattempt | reattempt | day_offset mismatch: expected 3, got 1 |
| HOLD005 | en | reattempt | reattempt | day_offset mismatch: expected 2, got 1 |
| HOLD007 | en | reattempt | unclear | action mismatch: expected reattempt, got unclear |
| HOLD008 | en | prepaid | handed_to_ops | action mismatch: expected prepaid, got handed_to_ops |
| HOLD010 | hi | prepaid | unclear | action mismatch: expected prepaid, got unclear |
| HOLD012 | en | rto | unclear | action mismatch: expected rto, got unclear |
| HOLD016 | en | address_update | address_update | line1 mismatch: expected "Flat 204, Palm Grove", got "Please update address: Flat 204, Palm Grove" |
| HOLD021 | en | redirect | unclear | action mismatch: expected redirect, got unclear |
| HOLD022 | hinglish | redirect | unclear | action mismatch: expected redirect, got unclear |
| HOLD027 | en | rto | unclear | action mismatch: expected rto, got unclear |

### holdout_conversations.jsonl (hybrid)

- **Overall accuracy:** 29/30 (**96.67%**)
- **Rescued (DONE) count:** 24
- **LLM calls:** 19 total (0.633 per conversation)
- **Cost:** ₹0.0641 total | ₹0.0021 per conversation | ₹0.0027 per rescued shipment

#### Accuracy by Action

| Action | Passed | Total | Accuracy |
| :--- | ---: | ---: | ---: |
| address_update | 4 | 5 | 80.0% |
| close_politely | 2 | 2 | 100.0% |
| opt_out | 2 | 2 | 100.0% |
| prepaid | 4 | 4 | 100.0% |
| reattempt | 7 | 7 | 100.0% |
| redirect | 2 | 2 | 100.0% |
| rto | 8 | 8 | 100.0% |

#### Accuracy by Language

| Language | Passed | Total | Accuracy |
| :--- | ---: | ---: | ---: |
| en | 10 | 11 | 90.9% |
| hi | 5 | 5 | 100.0% |
| hinglish | 9 | 9 | 100.0% |
| ta | 5 | 5 | 100.0% |

#### Confusion Table (Gold \ Predicted)

| Gold \ Predicted | address_update | close_politely | opt_out | prepaid | reattempt | redirect | rto |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| address_update | 5 | 0 | 0 | 0 | 0 | 0 | 0 |
| close_politely | 0 | 2 | 0 | 0 | 0 | 0 | 0 |
| opt_out | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| prepaid | 0 | 0 | 0 | 4 | 0 | 0 | 0 |
| reattempt | 0 | 0 | 0 | 0 | 7 | 0 | 0 |
| redirect | 0 | 0 | 0 | 0 | 0 | 2 | 0 |
| rto | 0 | 0 | 0 | 0 | 0 | 0 | 8 |

#### Failures (1)

| Conversation ID | Language | Gold | Predicted | Reason |
| :--- | :--- | :--- | :--- | :--- |
| HOLD016 | en | address_update | address_update | line1 mismatch: expected "Flat 204, Palm Grove", got "Please update address: Flat 204, Palm Grove" |

# Evaluation Results Summary

| Dataset | Mode | Passed / Total | Accuracy | LLM Calls / Conv | ₹ / Conv | ₹ / Rescued |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| extra_conversations.jsonl | rules-only | 27/40 | 67.5% | 0 | ₹0.0000 | ₹0.0000 |

# Evaluation Report

Generated: 2026-12-22T10:01:01.198Z

### extra_conversations.jsonl (rules-only)

- **Overall accuracy:** 27/40 (**67.5%**)
- **Rescued (DONE) count:** 18
- **LLM calls:** 0 total (0 per conversation)
- **Cost:** ₹0.0000 total | ₹0.0000 per conversation | ₹0.0000 per rescued shipment

#### Accuracy by Action

| Action | Passed | Total | Accuracy |
| :--- | ---: | ---: | ---: |
| address_update | 6 | 6 | 100.0% |
| close_politely | 4 | 4 | 100.0% |
| handed_to_ops | 1 | 1 | 100.0% |
| no_promise | 4 | 4 | 100.0% |
| no_reply | 1 | 1 | 100.0% |
| opt_out | 4 | 4 | 100.0% |
| prepaid | 2 | 4 | 50.0% |
| reattempt | 2 | 8 | 25.0% |
| redirect | 0 | 4 | 0.0% |
| rto | 3 | 4 | 75.0% |

#### Accuracy by Language

| Language | Passed | Total | Accuracy |
| :--- | ---: | ---: | ---: |
| en | 10 | 14 | 71.4% |
| hi | 5 | 9 | 55.6% |
| hinglish | 7 | 9 | 77.8% |
| ta | 5 | 8 | 62.5% |

#### Confusion Table (Gold \ Predicted)

| Gold \ Predicted | address_update | close_politely | handed_to_ops | no_promise | no_reply | opt_out | prepaid | reattempt | rto | unclear |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| address_update | 6 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| close_politely | 0 | 4 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| handed_to_ops | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| no_promise | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 | 0 | 0 |
| no_reply | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
| opt_out | 0 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 |
| prepaid | 0 | 0 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 2 |
| reattempt | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 6 | 0 | 2 |
| redirect | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 4 |
| rto | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 3 | 1 |

#### Failures (13)

| Conversation ID | Language | Gold | Predicted | Reason |
| :--- | :--- | :--- | :--- | :--- |
| EXTRA002 | en | reattempt | unclear | action mismatch: expected reattempt, got unclear |
| EXTRA003 | en | reattempt | reattempt | day_offset mismatch: expected 3, got 1 |
| EXTRA005 | hi | reattempt | reattempt | day_offset mismatch: expected 2, got 1 |
| EXTRA006 | ta | reattempt | reattempt | day_offset mismatch: expected 2, got 1 |
| EXTRA007 | hi | reattempt | unclear | action mismatch: expected reattempt, got unclear |
| EXTRA008 | hi | prepaid | unclear | action mismatch: expected prepaid, got unclear |
| EXTRA023 | ta | prepaid | unclear | action mismatch: expected prepaid, got unclear |
| EXTRA024 | en | rto | unclear | action mismatch: expected rto, got unclear |
| EXTRA032 | en | redirect | unclear | action mismatch: expected redirect, got unclear |
| EXTRA033 | hinglish | redirect | unclear | action mismatch: expected redirect, got unclear |
| EXTRA034 | hi | redirect | unclear | action mismatch: expected redirect, got unclear |
| EXTRA035 | ta | redirect | unclear | action mismatch: expected redirect, got unclear |
| EXTRA040 | hinglish | reattempt | reattempt | day_offset mismatch: expected 2, got 1 |

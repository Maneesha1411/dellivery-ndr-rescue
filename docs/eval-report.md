# Evaluation Results Summary

| Dataset | Mode | Passed / Total | Accuracy | LLM Calls / Conv | ₹ / Conv | ₹ / Rescued |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| sample_conversations (300) | rules-only | 282/300 | 94% | 0 | ₹0.0000 | ₹0.0000 |
| extra_conversations (40) | rules-only | 27/40 | 67.5% | 0 | ₹0.0000 | ₹0.0000 |

# Evaluation Report

Generated: 2026-12-22T10:44:16.777Z

### sample_conversations (300) (rules-only)

- **Overall accuracy:** 282/300 (**94%**)
- **Rescued (DONE) count:** 209
- **LLM calls:** 0 total (0 per conversation)
- **Cost:** ₹0.0000 total | ₹0.0000 per conversation | ₹0.0000 per rescued shipment

#### Accuracy by Action

| Action | Passed | Total | Accuracy |
| :--- | ---: | ---: | ---: |
| address_update | 55 | 55 | 100.0% |
| close_politely | 20 | 20 | 100.0% |
| no_promise | 17 | 17 | 100.0% |
| no_reply | 21 | 21 | 100.0% |
| opt_out | 15 | 15 | 100.0% |
| prepaid | 31 | 31 | 100.0% |
| reattempt | 97 | 97 | 100.0% |
| redirect | 0 | 18 | 0.0% |
| rto | 26 | 26 | 100.0% |

#### Accuracy by Language

| Language | Passed | Total | Accuracy |
| :--- | ---: | ---: | ---: |
| en | 88 | 94 | 93.6% |
| hi | 65 | 69 | 94.2% |
| hinglish | 84 | 88 | 95.5% |
| ta | 45 | 49 | 91.8% |

#### Confusion Table (Gold \ Predicted)

| Gold \ Predicted | address_update | close_politely | no_promise | no_reply | opt_out | prepaid | reattempt | rto | unclear |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| address_update | 55 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| close_politely | 0 | 20 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| no_promise | 0 | 0 | 17 | 0 | 0 | 0 | 0 | 0 | 0 |
| no_reply | 0 | 0 | 0 | 21 | 0 | 0 | 0 | 0 | 0 |
| opt_out | 0 | 0 | 0 | 0 | 15 | 0 | 0 | 0 | 0 |
| prepaid | 0 | 0 | 0 | 0 | 0 | 31 | 0 | 0 | 0 |
| reattempt | 0 | 0 | 0 | 0 | 0 | 0 | 97 | 0 | 0 |
| redirect | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 18 |
| rto | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26 | 0 |

#### Failures (18)

| Conversation ID | Language | Gold | Predicted | Reason |
| :--- | :--- | :--- | :--- | :--- |
| CONV013 | hinglish | redirect | unclear | action mismatch: expected redirect, got unclear |
| CONV043 | en | redirect | unclear | action mismatch: expected redirect, got unclear |
| CONV047 | en | redirect | unclear | action mismatch: expected redirect, got unclear |
| CONV050 | ta | redirect | unclear | action mismatch: expected redirect, got unclear |
| CONV056 | en | redirect | unclear | action mismatch: expected redirect, got unclear |
| CONV084 | ta | redirect | unclear | action mismatch: expected redirect, got unclear |
| CONV117 | ta | redirect | unclear | action mismatch: expected redirect, got unclear |
| CONV149 | hi | redirect | unclear | action mismatch: expected redirect, got unclear |
| CONV171 | hinglish | redirect | unclear | action mismatch: expected redirect, got unclear |
| CONV172 | en | redirect | unclear | action mismatch: expected redirect, got unclear |
| CONV181 | hi | redirect | unclear | action mismatch: expected redirect, got unclear |
| CONV224 | hi | redirect | unclear | action mismatch: expected redirect, got unclear |
| CONV238 | en | redirect | unclear | action mismatch: expected redirect, got unclear |
| CONV240 | en | redirect | unclear | action mismatch: expected redirect, got unclear |
| CONV266 | hinglish | redirect | unclear | action mismatch: expected redirect, got unclear |
| CONV277 | hinglish | redirect | unclear | action mismatch: expected redirect, got unclear |
| CONV285 | hi | redirect | unclear | action mismatch: expected redirect, got unclear |
| CONV292 | ta | redirect | unclear | action mismatch: expected redirect, got unclear |

### extra_conversations (40) (rules-only)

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

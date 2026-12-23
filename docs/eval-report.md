# Evaluation Results Summary

| Dataset | Mode | Passed / Total | Accuracy | LLM Unavailable | LLM Calls / Conv | ₹ / Conv | ₹ / Rescued |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| sample_conversations (300) | rules-only | 282/300 | 94% | 0 | 0 | ₹0.0000 | ₹0.0000 |
| extra_conversations (40) | rules-only | 33/40 | 82.5% | 0 | 0 | ₹0.0000 | ₹0.0000 |

# Evaluation Report

Generated: 2026-12-23T05:01:02.479Z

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

#### LLM Unavailable (0)

None.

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

- **Overall accuracy:** 33/40 (**82.5%**)
- **Rescued (DONE) count:** 20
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
| prepaid | 4 | 4 | 100.0% |
| reattempt | 6 | 8 | 75.0% |
| redirect | 0 | 4 | 0.0% |
| rto | 3 | 4 | 75.0% |

#### Accuracy by Language

| Language | Passed | Total | Accuracy |
| :--- | ---: | ---: | ---: |
| en | 11 | 14 | 78.6% |
| hi | 7 | 9 | 77.8% |
| hinglish | 8 | 9 | 88.9% |
| ta | 7 | 8 | 87.5% |

#### Confusion Table (Gold \ Predicted)

| Gold \ Predicted | address_update | close_politely | handed_to_ops | no_promise | no_reply | opt_out | prepaid | reattempt | rto | unclear |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| address_update | 6 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| close_politely | 0 | 4 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| handed_to_ops | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| no_promise | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 | 0 | 0 |
| no_reply | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
| opt_out | 0 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 |
| prepaid | 0 | 0 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 |
| reattempt | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 6 | 0 | 2 |
| redirect | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 4 |
| rto | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 3 | 1 |

#### LLM Unavailable (0)

None.

#### Failures (7)

| Conversation ID | Language | Gold | Predicted | Reason |
| :--- | :--- | :--- | :--- | :--- |
| EXTRA002 | en | reattempt | unclear | action mismatch: expected reattempt, got unclear |
| EXTRA007 | hi | reattempt | unclear | action mismatch: expected reattempt, got unclear |
| EXTRA024 | en | rto | unclear | action mismatch: expected rto, got unclear |
| EXTRA032 | en | redirect | unclear | action mismatch: expected redirect, got unclear |
| EXTRA033 | hinglish | redirect | unclear | action mismatch: expected redirect, got unclear |
| EXTRA034 | hi | redirect | unclear | action mismatch: expected redirect, got unclear |
| EXTRA035 | ta | redirect | unclear | action mismatch: expected redirect, got unclear |

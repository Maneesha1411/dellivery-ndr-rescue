# Evaluation Results Summary

| Dataset | Mode | Passed / Total | Accuracy | LLM Unavailable | LLM Calls / Conv | ₹ / Conv | ₹ / Rescued |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| sample_conversations.jsonl | hybrid | 300/300 | 100% | 0 | 0.063 | ₹0.0002 | ₹0.0003 |

# Evaluation Report

Generated: 2026-12-23T04:39:23.710Z

### sample_conversations.jsonl (hybrid)

- **Overall accuracy:** 300/300 (**100%**)
- **Rescued (DONE) count:** 209
- **LLM calls:** 19 total (0.063 per conversation)
- **Cost:** ₹0.0562 total | ₹0.0002 per conversation | ₹0.0003 per rescued shipment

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
| redirect | 18 | 18 | 100.0% |
| rto | 26 | 26 | 100.0% |

#### Accuracy by Language

| Language | Passed | Total | Accuracy |
| :--- | ---: | ---: | ---: |
| en | 94 | 94 | 100.0% |
| hi | 69 | 69 | 100.0% |
| hinglish | 88 | 88 | 100.0% |
| ta | 49 | 49 | 100.0% |

#### Confusion Table (Gold \ Predicted)

| Gold \ Predicted | address_update | close_politely | no_promise | no_reply | opt_out | prepaid | reattempt | redirect | rto |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| address_update | 55 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| close_politely | 0 | 20 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| no_promise | 0 | 0 | 17 | 0 | 0 | 0 | 0 | 0 | 0 |
| no_reply | 0 | 0 | 0 | 21 | 0 | 0 | 0 | 0 | 0 |
| opt_out | 0 | 0 | 0 | 0 | 15 | 0 | 0 | 0 | 0 |
| prepaid | 0 | 0 | 0 | 0 | 0 | 31 | 0 | 0 | 0 |
| reattempt | 0 | 0 | 0 | 0 | 0 | 0 | 97 | 0 | 0 |
| redirect | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 18 | 0 |
| rto | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26 |

#### LLM Unavailable (0)

None.

#### Failures (0)

None.

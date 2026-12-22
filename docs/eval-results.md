# Evaluation Results Summary

| Dataset | Mode | Before (Passed / Total) | Accuracy | LLM Calls / Conv | ₹ / Conv | ₹ / Rescued |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| sample_conversations (300) | rules-only | 282/300 | 94% | 0 | ₹0.0000 | ₹0.0000 |
| sample_conversations (300) | hybrid | 300/300 | 100% | 0.06 | ₹0.0002 | ₹0.0003 |
| extra_conversations (40) | rules-only | 27/40 | 67.5% | 0 | ₹0.0000 | ₹0.0000 |
| extra_conversations (40) | hybrid | 39/40 | 97.5% | 0.475 | ₹0.0015 | ₹0.0027 |
| holdout_conversations (30) | rules-only | 17/30 | 56.67% | 0 | ₹0.0000 | ₹0.0000 |
| holdout_conversations (30) | hybrid | 29/30 | 96.67% | 0.633 | ₹0.0021 | ₹0.0027 |

## Known failures

- **`EXTRA033` (`hinglish`):** `"Aaj kal bahut thand hai yaar"` (gold: `redirect`) is classified as `unclear` by Gemini rather than `off_topic`, so the bot replies with the `unclear` prompt instead of `off_topic_redirect`. We left it as-is because:
  1. It is a single ambiguous Hinglish small-talk sentence with no clear intent, so returning `unclear` (asking the customer which delivery action they want) is safe and makes no TMS write.
  2. Adding ad-hoc keyword rules for weather/small-talk would overfit to one test sentence rather than testing genuine generalization.
- **`HOLD016` (`en`, before):** `"Please update address: Flat 204, Palm Grove, near Apollo Pharmacy, 560034"` kept the intro phrase `"Please update address:"` inside `line1` instead of stripping it.

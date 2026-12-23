# Evaluation Results Summary

| Dataset | Mode | Before | After | Wrong Confident (Rules) | LLM Unavailable | LLM Calls / Conv (After) | ₹ / Conv (After) | ₹ / Rescued (After) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| sample_conversations (300) | rules-only | 282/300 (94%) | 282/300 (94%) | 0 | 0 | 0 | ₹0.0000 | ₹0.0000 |
| sample_conversations (300) | hybrid | 300/300 (100%) | 300/300 (100%) | — | 0 | 0.063 | ₹0.0002 | ₹0.0003 |
| extra_conversations (40) | rules-only | 27/40 (67.5%) | 33/40 (82.5%) | 0 | 0 | 0 | ₹0.0000 | ₹0.0000 |
| extra_conversations (40) | hybrid | 39/40 (97.5%) | 40/40 (100%) | — | 0 | 0.25 | ₹0.0008 | ₹0.0013 |
| holdout_conversations (30) | rules-only | 17/30 (56.67%) | 23/30 (76.67%) | 0 | 0 | 0 | ₹0.0000 | ₹0.0000 |
| holdout_conversations (30) | hybrid | 29/30 (96.67%) | 30/30 (100%) | — | 0 | 0.30 | ₹0.0009 | ₹0.0012 |

> The holdout was created and frozen before the rule changes. One general bug (address lead-in text, HOLD016) was found on the holdout baseline and fixed with a general rule. The holdout should not be used for further tuning.

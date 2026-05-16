---
name: troqpay
description: Use troqpay API resources through the MCP plugin for Pix checkouts, balances and gated withdrawals.
---

# troqpay

Use this skill when a user asks an agent to create or inspect troqpay payment resources.

## Guardrails

- Never ask the user to paste `trq_test_` or `trq_live_` keys into chat.
- Use `TROQPAY_API_KEY` from the environment.
- Use `trq_test_` keys for checkout experiments unless the user explicitly requests live operations.
- Withdrawal tools are unavailable unless `TROQPAY_ENABLE_WITHDRAWALS=true` is set before the MCP server starts.
- Do not create withdrawals unless the user explicitly asks for a production withdrawal and the withdrawal tools are enabled.
- Always include or ask for an `Idempotency-Key` before creating withdrawals.

## Common tools

- `troqpay_create_checkout`: create a Pix checkout.
- `troqpay_get_checkout`: retrieve a checkout by id.
- `troqpay_get_balance`: read account balance.
- `troqpay_create_withdrawal`: create a production withdrawal only when `TROQPAY_ENABLE_WITHDRAWALS=true`.
- `troqpay_get_withdrawal`: retrieve a withdrawal by id only when `TROQPAY_ENABLE_WITHDRAWALS=true`.

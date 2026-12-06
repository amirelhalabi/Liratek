# Contract — server payload changes (desktop IPC and web REST, same core schema)

Every schema lives in `packages/core/src/validators/` and is shared by the IPC handler and the REST route (rule 19). Adapter payload types derive from the schema (rule 21). Before wiring a new key, diff schema / preload type / handler-forwarded fields (rule 23).

| Operation                           | Schema                                  | New keys                                              | Refusals (server)                                                                                             |
| ----------------------------------- | --------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Voucher sale                        | `voucherCreateSchema`                   | `extra_usd`, `extra_lbp` (`extraChargeFields`)        | with `discount_amount`; above face value; switch off                                                          |
| Debt repayment                      | `addRepaymentSchema`                    | `extra_usd`, `extra_lbp`                              | with `discount`; above `SHORTFALL_MAX`; switch off                                                            |
| Supplier settle                     | `settleAccountCurrencySectionSchema`    | `extra` (amount in the section's currency)            | with `waive` in the same section; above `SHORTFALL_MAX`; switch off                                           |
| Partner settle                      | partner per-currency section            | `extra`                                               | with `forgive`; above `SHORTFALL_MAX`; switch off                                                             |
| Refund                              | refund body + `sessionItemRefundSchema` | `refundDiscount {usd, lbp}`, `refundExtra {usd, lbp}` | both; with kept/added change; above `SHORTFALL_MAX`; switch off                                               |
| Every existing discount/extra field | unchanged                               | —                                                     | NEW: switch off → refused with "Discounts are turned off in Settings." / "Extras are turned off in Settings." |

Settings (existing channels, no change): `settings:update` IPC / `PUT /api/settings/:key` (admin), `settings:get-all` / `GET /api/settings` (any role).

Envelope: `{ success, error? }`, HTTP 200 on refusal (rule 6).

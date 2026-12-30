# Separate stop-execution reserve paper experiment

The existing protected timing study sizes entries against the stop reference plus modeled charges. Adverse execution beyond that stop can exceed the entry risk budget. This experiment reserves for a hypothetical execution 200 basis points below the stop before calculating position size. The 2% shock is a fixed engineering stress assumption, not a calibrated quantile, a prediction or a guarantee. It was chosen before the separate forward sample and is not optimized on historical returns.

The exit trigger, actual modeled exit prices, fees, signal rules, 0.5% entry risk budget, asset cap, combined exposure cap, daily/weekly/peak triggers, cooldowns and trailing stops keep their original definitions. The buffered price is used only for sizing and reserving admission capacity. It is not a replacement stop order. For held positions, compute additional admission reserve against their current trailing stop less 2%. This can restrict new entries. If actual modeled exit is at or above the initial buffered price with the same units and costs, the original entry risk budget must hold. A worse gap, different costs, liquidity, unobserved order-book path or multiple adverse fills can cause larger losses. Account-level thresholds are triggers, not hard maximum drawdowns.

Four arms are compared over the same observed seven-market 15-minute tape:

- DAILY and DAILY_BUFFER, identical daily signals and execution assumptions, with normal or buffered sizing.
- GUARDED and GUARDED_BUFFER, identical guarded intraday signals and execution assumptions, with normal or buffered sizing.

Each starts flat with 10,000 hypothetical USD. Fixed cases use fee/slippage basis points per side of 25/25, 80/25, and 25/25 with adverse stop fills at the interval low. Normal and buffered portfolios may follow different state paths because size changes cash, marks, admissions and locks. No automatic rule choice or capital deployment. Do not change the existing scheduled studies or operating observers.

The research window starts 2026-12-31 UTC, spans 90 complete UTC days and freezes after 2027-03-30 UTC, plus original warmup. No pilot trades. Before the first completed 15-minute bar, print WAITING_FOR_FORWARD. Read the existing private verified collector checkpoint on demand. Do not create a new collector, timer or state file. The reader requires a fresh checkpoint and explicit permission to use the data. It accesses no exchange and makes no orders.

```bash
node scripts/crypto-stop-buffer-review-v1.mjs --trial "$TRIAL" --confirm-permitted --compact
```

Review the buffered candidate only after the whole prospective period. Report count, net marked and closed P/L, closed profit excluding the best entry date, maximum interval drawdown, modeled budget overruns, halts, exposure and cost scenarios alongside the paired controls. A nonpositive net or residual after removing the best day, risk overrun, higher drawdown, lack of improvement over the buffered daily comparator or fewer than 30 closed trades is a reason for caution. No passing result authorizes live execution.

Run `node --test tests/crypto-timing*.test.mjs tests/crypto-stop-buffer-v1.test.mjs` and the repository's `npm run check`. Revert by discarding this isolated checkout. The exact original operating replay must remain unchanged.

# Shared cash portfolio research V3

**Research only; production gate NO_GO.** This is an additive offline study, not an execution adapter, cron job, paper observer modification, or recommended allocation. V2's archive parser, locked daily breakout classifier, unit-cost contract and daily risk metrics remain unchanged.

## Model and invariants

- BTC/USD and ETH/USD must have identical contiguous completed UTC daily calendars. The first 49 daily observations are warmup only; an explicit evaluation start may be later. The existing classifier receives only the completed prefix.
- One USD cash ledger; at most one long position per asset. Close signals enter the next open, exit at the configured holding-day close, and do not overlap within an asset. Orders lacking a complete modeled exit are censored. Cash starts fresh per evaluation.
- At the open, value existing positions at modeled net liquidation prices; determine budget as the lesser of available cash and unused portfolio exposure allowance. Each candidate requests its configured fraction of pre-entry NAV. If simultaneous requests exceed the budget, scale them proportionally. No leverage, shorting, same-day close proceeds funding the morning entry, or arbitrary asset priority. Record admissions, rejections, entries and exits.
- Entry cost includes fee and adverse slippage; marks and exits apply modeled liquidation costs. Daily close NAV = cash + liquidation value. End cash reconciles with initial cash plus all realized net profits. Return, drawdown, volatility, Sharpe, Sortino and trade metrics use the existing V2 risk metric contract and daily marks; exposure days include any day held, even exit days.
- Drawdown halt checks the open, post-entry open and close against the running **daily close** high-water mark including starting capital. Once tripped, no new entries for that evaluation. Existing trades retain their scheduled exits; this is not a stop loss, forced liquidation, or guarantee of maximum loss.
- Exposure and per-asset limits are **admission** limits, not continuously maintained targets. Price drift can exceed either; new admissions respect remaining capacity without selling existing holdings. Daily bars cannot establish intraday risk or execution feasibility. No funding, exchange minimums, liquidity or market impact are modeled beyond proportional costs.
- Daily marks, event/trade journals, configuration, normalized input hashes and CLI raw archive hashes are deterministic for identical inputs and runtime. No date/time-of-run fields, random results, credentials, exchange requests, orders or mutable production state.

## Offline use

Run with the repository-supported patched Node runtime. Both already-authorized local archives must have the Kraken daily filename and complete requested date range. The CLI fails closed if permission is not explicitly confirmed, calendars misalign, parameters or data are invalid, or unsupported flags are supplied. Report JSON is stdout only; refusal goes to stderr and returns nonzero.

```bash
node --test tests/crypto-portfolio-v3.test.mjs
node scripts/backtest-portfolio-v3.mjs \
  --btc /path/XBTUSD_1440.csv --eth /path/ETHUSD_1440.csv \
  --from 2019-11-13 --evaluation-from 2020-01-01 \
  --through 2026-09-30 --completed-through 2026-09-30 \
  --capital 10000 --allocation .25 --max-exposure .5 --max-drawdown 15 \
  --holding 5 --fee-bps 10 --slippage-bps 10 --confirm-permitted > portfolio.json
```

The dates above illustrate an evaluation with pre-period warmup. Allocation .25 (per asset), exposure .5 (combined), drawdown 15 percent, hold 5 sessions, and 10 bps per side each for fee/slippage are experimental research settings, not calibrated live limits. Test cost stress and fresh prospective evidence separately. Past V2 independent-account performance does not validate the V3 shared-ledger strategy.

## Acceptance

Synthetic tests check simultaneous and staggered entries, allocation and cash limits, drift and admission controls, both open and close halt paths, friction, prefix isolation, tail censoring and bad inputs, exact replay on 25 engineered cases, and the archive CLI. Run the V2 regression suites as well. On the VPS, use a separate research checkout; pin the candidate commit, run tests, run the archive CLI twice with identical inputs and compare the exact JSON bytes. Save both input hashes, configuration, metrics, trade and event journals, and commit identity. Distinguish code regression success from historical data acceptance and prospective evidence. No production promotion is authorized.

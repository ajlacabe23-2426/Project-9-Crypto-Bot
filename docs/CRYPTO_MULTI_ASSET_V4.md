# Project 9 V4 — multi-asset executable research candidate

**Offline research and hypothetical fills only. NO_GO.** No broker, exchange credentials, scheduler, paper-observer changes, live order routes, portfolio deployment or production promotion.

V4 is an additive candidate from the verified V3 branch. It reuses the locked breakout classifier, validated Kraken archive parser, V2 cost/risk contracts and V3 shared-ledger sequencing. The V3 module and CLI remain unchanged. Research objective: compare liquidity-screened multi-asset selection against the unchanged breakout control and cash, rather than choose a winner after observing results.

## Models

- BREAKOUT: existing 20-high/50-SMA signal, next open entry and configured fixed close exit. All eligible simultaneous signals compete proportionally for available capital.
- MOMENTUM: rank all eligible assets each completed close by positive trailing 90-calendar-day simple return; top N (default two), deterministic pair-name tie break. A held position can occupy a ranked slot; no forced rotation. Entry the next open, same fixed holding period as control (default five days).
- VOL_SCALED: identical ranking and holding rules; requested entry allocation multiplier min(1, 0.40 / trailing annualized sample volatility of 90 daily simple returns using 365 days). Zero volatility is ineligible. The 40% target scales new orders only, is not a guarantee or portfolio volatility target. No upscaling or leverage.
- CASH: identical evaluation dates, no positions, zero-interest hypothetical cash benchmark.
- Optional minimum trailing 30-day arithmetic mean of close times base-unit volume is a notional volume proxy, not live depth or actual turnover. Defaults to zero pending data screening.

Supported USD pairs: BTC, ETH, SOL, XRP, LINK, LTC, ADA, any unique nonempty subset. Strict common contiguous calendars, at least 91 completed bars including signal close, explicit evaluation start with 90 preceding observations. The selected universe is fixed by the operator, not a historical listings universe; missing data, gaps or absent pair files fail closed. No invented data or automatic dropping of assets. BTC filename XBTUSD_1440.csv; other names use base+USD_1440.csv. Data permission is declared by operator; hashes establish byte identity, not market authenticity.

The three active models share one cash ledger **within each simulation**, with per-asset / total admission limits, no same-asset overlap or use of same-close proceeds for opening entries. Liquidation marks include modeled fees/slippage; drawdown halt permanently blocks new entries during that evaluation but existing positions exit on schedule. Max marked holdings can drift above admission caps. No automatic halt reset in a continuous evaluation. All journals are deterministic with explicit signals, scores, sizes, fills, daily equity, cash and source hashes.

## Run

Use supported patched Node, no npm dependencies. In a separate research checkout:

```bash
node --test tests/crypto-portfolio-v4.test.mjs
node scripts/backtest-portfolio-v4.mjs \
  --archive-dir /path/to/permitted/datasets --pairs BTC/USD,ETH/USD \
  --from 2020-01-01 --evaluation-from 2023-01-01 \
  --through 2026-09-30 --completed-through 2026-09-30 \
  --model ALL --fee-bps 10 --slippage-bps 10 --confirm-permitted > comparison.json
```

Add additional pairs only after confirming complete common-date permitted archives. Run cost scenarios separately, compare exact bytes on repeat, record commit and archive hashes. ALL emits four independent full reports with metrics and journals; it never selects a winning strategy automatically. Experiment settings are provisional, not fitted or recommended investments. Keep holdings/costs and dates identical for comparison; future previously unseen data and realistic execution feasibility are separate gates. A long-only equal-weight buy-and-hold benchmark, per-asset costs, point-in-time universe, correlation optimization and independent prospective paper fill persistence/recovery are planned, not implemented in this increment.

## Release path

1. V4 deterministic core/CLI regression and exact V3 parity, synthetic seven-asset contention, rank/volatility rules, prefix isolation, bad input, costs, halts and independent-process replay.
2. Isolated VPS historical acceptance with existing two archives, then permitted expanded universe and data completeness verification, benchmark/robustness experiments and frozen prospective candidate.
3. Separately authorized offline paper execution state machine: completed-bar ingestion, idempotent order intents, simulated fills, atomic journal persistence, stale-data refusal, restart/reconciliation, halt, duplicate protection and operational monitoring. No live adapter or real orders.
4. Independent prospective paper validation and owner review. Any future real execution requires separate explicit authorization, new compliance/security/execution reviews and demonstrated edge. No research metric grants production authorization.

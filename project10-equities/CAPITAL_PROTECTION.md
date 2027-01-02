# Project 10 — Capital protection overlay v0.1 (2027-01-02)

Status: **offline research implementation ONLY**. Existing VPS was observed active in DigitalOcean; remote shell and current Project 9 production settings were not accessed. No crypto changes, API authentication, orders, new services, deployments, or actual historical data fetch. Exact Project 9 running risk thresholds remain unverified; these are proposed equity-specific values derived from the same general protection principles, not a copy.

## Policy candidate (paper-only research)

All risk percentages refer to the **dedicated Project 10 capital sleeve**, not the entire Alpaca account. The sleeve amount is not yet approved. Backtest uses normalized simulated $100,000 and no borrowing leverage.

| Protection | Proposed value | Behavior |
|---|---:|---|
| Daily sleeve loss | 1% | Revoke further exposure for session and request flattening; after-close breach modeled at next open |
| Sleeve peak drawdown | 5% | Latch halt indefinitely; manual review/reset required in a future production runner |
| Per-position long initial/open target | 15% | Limit target notional |
| Per-position short initial/open target | 7.5% | Limit target notional, reflecting rebound and recall risks |
| Total target long exposure | 60% | No leverage; remaining capital stays unallocated |
| Total target short exposure | 30% | No leverage in modeled notional; real margin/borrow not modeled |
| Concurrent positions | 4 | Fixed research ETF universe |
| Risk sizing proxy | 0.5% per position at 2.5 × daily volatility | Scale target position down according to trailing 20 completed-session return volatility; not an actual stop or guaranteed loss |
| Missing / invalid volatility | No entry | Fail closed |
| Day/time | Prior completed daily bar, next eligible open | The research clock uses validated trading dates from historical data |
| Shared account | Hard gate on unapproved capital, missing ownership coordination, and unreconciled positions/orders | The current kit cannot submit orders |

The gates are independent of the trade signal. A bullish regime uses SPY > 101% of its 200-session SMA and positive 126-session asset momentum; a bearish regime uses SPY < 99% and negative asset momentum; neutral cash. The original frozen signal research remains intact; this overlay is a separate predefined candidate and should be tested against the unprotected signal, the long/cash ablation, and passive controls.

## Implementation and testing

- risk.py: deterministic risk state, exposure caps, daily/peak loss logic, failed-closed readiness gate.
- protected_backtest.py: applies those protections to the frozen daily strategy without any broker order capability, uses prior closes only for signal and volatility, detects loss at daily open and close, pays modeled friction/borrow carry, and simulates flattening at next open where necessary. Rebalances on signal changes; risk-reduction only for trading state that is unchanged. A missing-volatility target is zero.
- validate.py and fetch_alpaca.py: unchanged baseline validator and read-only data retrieval from original kit.
- test_risk.py and test_validate.py: deterministic synthetic checks. These are mechanics tests, not proof of profitable trading.

Run:
```bash
python3 -B -m unittest -v
python3 validate.py equity_daily.csv --output baseline_results.json
python3 protected_backtest.py equity_daily.csv --output protected_results.json
```

Obtain equity_daily.csv using the paper account with fetch_alpaca.py as described in README.md. No credentials in the archive. Keep research output isolated from Project 9.

## Mandatory integration gates before a runner can trade paper

1. Confirm current Project 9 protection semantics and files from a user-provided redacted config; no assumptions that old local project code matches deployed VPS.
2. Validate net performance of the frozen baseline and risk overlay out-of-sample with real data under base and stressed costs; compare long/short to long/cash. If the 5% latch permanently stops a retrospective window or rejects profitable periods, report rather than tuning on holdout. Backtest remains signal research only.
3. User establishes an explicit paper sleeve allocation/limit. Use separate strategy state/P&L, client order IDs, allowlisted equity symbols, isolated data/log directories. Do not share strategy positions or assume unused whole-account buying power.
4. Shared Alpaca account requires a real account-wide exposure/margin/capital coordinator respected by BOTH bots. Risk gate must fail closed until ready. Independent processes cannot safely guarantee aggregate exposure via snapshot checks alone. If Project 9 cannot integrate that coordinator without modification, use separate paper account or do not start Project 10 simultaneously.
5. Production risk state requires persisted, atomic high-water and daily-loss latch, durable ownership mapping, startup/broker reconciliation, NYSE calendar/clock checks, completed bars only, bounded fresh market data, idempotency/retries, and reduce-only flatten logic. No implementation or test of broker execution in this kit. No service started.
6. Short only if paper account/asset eligibility, shortable/easy-to-borrow status and sufficient available margin are verified; real borrow fees and availability require separate historical data. Do not route a short as a long sale unless current owned positions are reconciled. Never close positions belonging to Project 9.
7. Test gap/overnight shock, market holidays/early closes, stale data, API errors, restart during partial fill, duplicate IDs, rejected flatten, account-level budget conflict. Paper trading has execution limitations; do not claim a 1% or 5% loss ceiling is guaranteed because gaps and slippage can exceed it.

The strategy and every limit are research candidates. Live capital is out of scope.

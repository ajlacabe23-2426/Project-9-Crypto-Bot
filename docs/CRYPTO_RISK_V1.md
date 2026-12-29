# Project 9 | Daily risk replay V1

A separate research candidate against cycle V1. Frozen seven-market BREAKOUT strategy, identical price inputs and warmup for both arms, independent initial simulated USD 10,000 ledgers. No broker, timer, dashboard modification, order route, checkpoint write, or automatic promotion. NO_GO.

## Reproduce

From the candidate root, run as the owner on a trusted private snapshot. Use a canonical path to the directory containing manifest.json. Pass the permission flag only with authorization for local research.

```sh
node --test tests/crypto-risk-v1.test.mjs
node scripts/compare-crypto-risk-v1.mjs --snapshot "$SNAPSHOT" --from "$START" --through "$END" --confirm-permitted
```

The CLI writes JSON to stdout. Add --details for trades, daily equity, events and final pending/open state. Each arm uses the specified evaluation dates with at least 90 earlier completed days. The end date is inclusive. Each run starts in cash, so never use rolling windows to resume a paused account. For shadow comparisons keep START fixed and advance END. Each 25 or 50 case uses that many basis points each for fees and adverse slippage on each side. Stress assumes an intraday stop fills at the session low. All output is hypothetical. Snapshot hashes detect changes relative to the manifest, which cannot authenticate the provider. Compare disjoint time periods and include weak results. A retrospective check on a known loss is diagnostic, not untouched validation.

## Model, in UTC

- Day T closes above the previous 20-day high and 50-day SMA. Only T and earlier bars can signal. Enter at T+1 open. Keep the five-session time exit at T+5 close.
- Start the stop two 14-day average true ranges below the raw open. Use a simple rolling mean of max(high, previous close) minus min(low, previous close). Reject nonpositive or invalid stops. At each close, raise the floor to close minus the updated distance if higher, effective next open. An opening gap uses the worse open. Entry-day lows count. No same-bar high watermark or favorable gap assumption.
- Per unit, subtract net modeled stop proceeds from fee/slippage-inclusive entry spend. Limit quantity by 0.5% of opening liquidation equity divided by that unit loss, and by 10% per market. Simultaneous entries scale proportionally to fit cash, 30% gross exposure and the tightest remaining loss budget after reserving existing positions down to their stops. Existing holdings may drift above admission caps. Prices can gap through every budget.
- Compare net equity to 99% of previous close, 97% of prior Sunday close (initial equity for a partial week) and 95% of running close peak including starting cash. Evaluate after gap exits, after opening entries and at close. A breach simulates closing remaining holdings at that mark with costs. Refuse new entries through that UTC day, through Sunday or permanently for this replay, respectively. Day/week resets never override the emergency halt. Mark-based same-price exits are idealizations. Daily data cannot enforce an intraday account floor.
- Three consecutive losing exits block admissions for the remainder of the day and three subsequent full UTC days. Break even or profit resets the streak. Simultaneous exits use deterministic symbol order within phase. Record skipped entries, cooldowns, breaches and losses above the original risk budget. A closed-market gap, thin liquidity or correlated selloff can cause much larger losses.
- The 0.5/1/3/5% budgets, ATR settings, cooldown and caps are experimental design choices. No claim of optimality, profitability, guaranteed execution or venue-accurate fees. No modeled latency, queue depth, partial fills, order minimums or intrabar sequencing. Only triggers observed within daily candles can be studied. Intraday data and independent prospective validation are still required before operational use.

## Review and rollback

Confirm checksum refusal, no-future-bar tests, matching baseline, repeated reports, open risk and stress cases. Test emergency lock over a week boundary. Revert by discarding this isolated candidate. Never replace an existing cycle directory or start a second writer. Integration requires separate versioned state, independent replay verification, explicit operator reset policy and review of alerting, service isolation and failure recovery.

Method references: [CME position sizing](https://www.cmegroup.com/education/courses/trade-and-risk-management/proper-position-size.html), [Schwab volatility measures](https://www.schwab.com/learn/story/4-volatility-metrics-to-inform-your-trades), [Kraken stop loss mechanics](https://support.kraken.com/articles/7699391647892-stop-loss-orders).

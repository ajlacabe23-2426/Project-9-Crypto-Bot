# Are eligible breakouts getting passed over?

This offline paper check changes one entry condition. The control needs a daily close strictly above the prior 20 daily highs. The comparison uses the prior 10 highs. Both still require a close above the 50-day moving average. Both use the same next-open fills, cost model, position sizing, exposure caps, volatility stops, cooldowns and loss limits. The new adapters cannot select a rule for an operating account. The prospective 90-day study stays separate.

## Read the evidence

Run from a reviewed, isolated checkout with a supported Node runtime. Use the data owner's account and a permitted, owner-only seven-market snapshot through December 28, 2026. Keep private paths, data and output out of Git. The manifest argument pins the exact local archive. The last three directory arguments are optional for a historical run.

```sh
node scripts/crypto-opportunity-audit-v1.mjs \
  --snapshot "$SNAPSHOT" --manifest "$EXPECTED_SHA256" \
  --trial "$TRIAL" --directory "$DAILY_CYCLE" --snapshot-directory "$DATA_ROOT" \
  --confirm-permitted --compact
```

Omit `--compact` for JSON with individual closed outcomes, open marks, risk events by count and scenario details. A refusal returns 1. A partial account review returns 2. Stale or busy sources cannot supply an account result. Never remove locks to obtain an answer. The script reads existing files, makes no provider requests and has no state writer.

## Explain an empty account

The daily account has its own ledger. The 15-minute and hourly accounts manage risk at different intervals and screen at completed UTC daily closes. Signed percentages compare a close with each reference level. The tested predicates determine pass or fail even when display rounding obscures a small difference. In the compact table I denotes interval data and D denotes the separate daily data. A dash indicates missing or inapplicable evidence.

- MEAN50, HIGH20 and BOTH identify failed conditions. Pass10 requires both the shorter breakout and the mean. It describes a signal, without assuming a fill.
- HELD, COOLDOWN and HALTED explain why a fresh screen could be skipped. QUEUED and FILLED distinguish a signal from a later admission. LOCK, INVALID_STOP and CAPACITY describe a rejection at the opening bar.
- A faded breakout means at least one completed quarter-hour close cleared the prior 20-day high, then the UTC daily close failed that high. A wick alone does not count. This observation cannot establish a profitable intraday trade.
- The 10-day interval accounts are disposable replays from the same seed. Their net includes open marks. Each account has its own cash and start. Never sum them.

## Compare complete accounts

The 362-day replay begins January 1, 2026. The 632-day continuous replay begins after 90 days of history. Seven additional 90-day periods reset cash and positions independently, aligned to the last date. The windows overlap the continuous history, which has already been inspected. These are sensitivity checks. They supply no independent validation.

Costs are fee and slippage in basis points per side. Low uses 25/25 with adverse stop fills at the bar low. Daily drawdown uses closing equity. H indicates an emergency halt. Each comparison starts with 10,000 simulated USD.

The extra column counts closed trades passing the shorter rule on the same pair and signal date where the control actually screened, passed the mean and failed the longer breakout. Blocked, unresolved and already occupied opportunities stay separate. NoBest removes the largest positive closed outcome from that group. The portfolio sensitivity separately subtracts the single best 10-day win from the full account difference without resimulating later fills.

The full account difference reconciles added closed profit, other changes in admissions, displaced trades, changes in matched fills and the difference in open marks. Evaluate the account difference alongside losses, drawdown, overruns, halts, costs and consistency across windows. A higher trade count alone cannot justify relaxing a rule. No automatic selection or live execution is available.

## Verify and revert

Run `node --test tests/crypto-opportunity-v1.test.mjs tests/crypto-dashboard-v1.test.mjs` and `npm run check`. Compare repeated study digests on identical inputs. Check both cadences in the Risk tab with synthetic data. Discard the isolated checkout to roll back. No migration, checkpoint reset or service change is needed.

# Seven-market paper risk comparison

This read-only study uses the December 28, 2026 seven-market snapshot. It starts each account with 10,000 simulated USD on January 1, 2026. All 362 days through December 28 are included. The 360 earlier days from January 6, 2025 are history only. This archive has already been examined. No result establishes a trading edge or authorizes execution.

## Run from an isolated checkout

Use the data owner's account, a supported Node version and a clean checkout pinned to the reviewed commit. Leave the running checkout, timers and ledgers alone. Set SNAPSHOT to the exact owner-only daily-2026-12-28 directory containing the manifest and seven CSV files. Do not select a newer directory by modification time.

```sh
node --test tests/crypto-risk-review-v2.test.mjs
node scripts/crypto-risk-review-v2.mjs --crash-only
node scripts/crypto-risk-review-v2.mjs --snapshot "$SNAPSHOT" --confirm-permitted --compact
node scripts/crypto-risk-review-v2.mjs --snapshot "$SNAPSHOT" --confirm-permitted
```

Use the compact output for a first look. The full JSON also contains quarterly results, benchmark returns, dates, breach counts and artificial crashes. Save the manifest digest and review digest privately. Check them against a second run and the pre-existing comparison. The reader checks file hashes, permissions and the calendar. This cannot authenticate the upstream provider. Stop on any mismatch. There is no writer or automatic recovery. Rollback consists of discontinuing use of this study.

## Locked comparisons

The first six results to check are baseline, protected and stress at each cost level. Each is reconciled against the V1 comparison on the same archive. Fees and adverse slippage are each 25 basis points per side, then each 50. All five models use the same close signal and next-open entry. The benchmarks are flat cash and a BTC purchase at the first open marked for sale at the last close with each cost assumption.

| Model | Planned trade risk | Day / week | Peak halt | Asset / portfolio admission | Stop fill |
| --- | ---: | --- | ---: | --- | --- |
| baseline | — | — | 15% | 25% / 50% | Five-session time exit |
| protected | 0.50% | 1% / 3% | 5% | 10% / 30% | Stop or worse opening gap |
| stress | 0.50% | 1% / 3% | 5% | 10% / 30% | Session low on a touch, opening price on a gap |
| conservative | 0.25% | 0.50% / 2% | 3% | 5% / 15% | Stop or worse opening gap |
| conservativeStress | 0.25% | 0.50% / 2% | 3% | 5% / 15% | Session low on a touch, opening price on a gap |

Baseline halts block new entries while existing positions follow their exit schedules. The four stop-based models flatten at a detected emergency and remain halted. They retain the same trailing distance, holding period and three-loss cooldown. Admission limits constrain new exposure. Positions may drift. Price gaps and the time between observations can carry losses past a stop or halt trigger. The tighter policy is available only in the isolated daily study. There is no switch in the scheduled risk, interval or entry-filter APIs.

## Interpret the output

- Compare the full-period ending equity, closed and open P/L, daily closing drawdown, trade counts and halt dates together. A halt can leave a balance in cash for the rest of a run. Fewer losses after a halt do not demonstrate an improved signal.
- Worst trade is a single closed position. Worst day includes all changes in liquidation equity from the prior close or initial cash. Largest dollar drop measures peak to later close and may span days. A null peak date means starting cash. Dollar and percentage drawdown can peak on different dates. Missing losses show as null. The 250 USD counters are descriptive only.
- Over-plan counts closed losses above the allocated stop estimate. Over-budget counts losses above the full per-trade allowance before scaling. The latter is V1's overrun definition. Baseline has neither budget. One breach event can hit multiple limits.
- Quarterly evaluations use 90 prior sessions for warmup, then start flat each calendar quarter. The final quarter ends December 28. Compare all four independently. Never compound them or treat them as unseen validation.
- The synthetic seven-market drills start at 110 after the breakout and fall to 45, either at the next open or within a session that recovers. These are engineered price paths, separate from archived performance.

## Optional paired Monte Carlo study

On a separate analysis machine with a permitted private copy, use the full output mode. This CPU-intensive option is unnecessary for the primary comparison.

```sh
node scripts/crypto-risk-review-v2.mjs --snapshot "$SNAPSHOT" --confirm-permitted --bootstrap
```

The study draws 200 paths at each of two moving block lengths, 30 and 90 days. Seed 9 fixes the sequence. Each draw uses the same source dates across seven markets and all ten cases. Each next bar is scaled by the reconstructed previous close divided by its original previous close. This preserves the sampled overnight gap and intraday proportions. The last block is truncated to 362 days. The 90 preceding warmup days stay fixed. Signals, sizes, fees, exits and latching halts are recomputed for each path.

The output includes counts of losses, halts, paths with no closures and days losing at least 250 USD, plus nearest-rank 5th percentile and median return and 95th percentile drawdown. The paired counts compare the tighter rules with their same-cost, same-fill counterparts. They are conditional sensitivity checks. Resampling can distort trends, volume relationships and regime duration. These counts do not estimate future probabilities. There is no selection, deployment, exchange connectivity, order submission or change to prospective observations.

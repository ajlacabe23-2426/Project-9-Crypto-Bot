# Block 4 · Daily entry comparison

Paper research only. Parent #132. Do not promote or retune a rule using these results. The seven-market archive through 2026-12-28 has already been examined. Nothing here authenticates prices or guarantees an executable fill.

## Frozen design

- CONTROL reproduces the daily risk model. A close must exceed the current 50-day average and the previous 20 highs. Enter at the next open with modeled costs, size from risk, and retain the existing stops, loss locks, cooldown and emergency halt.
- TREND also requires the current 50-day average to exceed its value ten days earlier.
- VOLUME instead requires base-unit volume above the prior 20-day average, with a positive prior average.
- Compare each separately using 25/25, 40/25, 80/25 and 50/50 basis points for fee/slippage on each side plus the 25/25 adverse daily-low stop case. The 40 and 80 fee inputs reflect the [Kraken Pro spot table](https://www.kraken.com/pro/fees) viewed on Dec 28, 2026, before any discounts. They are fixed scenarios. No account tier, actual charges, maker queue, volume discounts, intraday path or fill probability are inferred.
- All simulations start at 10,000 with a 90-day history. Compare continuous net returns, daily drawdown, halts and seven disjoint, independently reset 90-day windows aligned to the end. Any short prefix appears only in the continuous run. Cash earns zero. A halt can cut off subsequent trades. Inspect counts and open positions.
- Gross P/L, fees and slippage use the same units and references as closed trades. Net plus separately marked open P/L reconciles to the change in equity. Flipped counts nonnegative price moves that became losses. Removing the best win is a concentration diagnostic only. The by-market and by-exit views overlap and must not be added together.

## Forward observation

Use the existing verified 15-minute archive that began Dec 28 UTC. Build daily bars only after all 96 quarters complete. Compare fresh accounts starting with the first full UTC session after the freeze, Dec 30, 2026, through Mar 29, 2027 inclusive. Dec 28–29 are warmup only. The first signal can enter on Dec 31 UTC. These are daily simulations distinct from the two intraday accounts. The current collector stores inputs. Compute results on demand with no second data writer or timer. Keep this revision fixed even if an archive result looks strong.

Review all arms together after 90 days. Consider a filter for further paper study only if it beats cash and CONTROL at 80/25, does not worsen drawdown there, has a positive adverse-case return, has no halts in any scenario, and records at least 30 closed trades at 80/25. These are exploratory review criteria. Sparse observations are inconclusive. No automatic selection or live permission.

## Operator procedure

Use the pinned clean checkout and patched Node as the data owner. Use only authorized local paths. Omit --compact for individual trades among the worst three losses, full window details and cost attribution.

```sh
node --test tests/crypto-entry-audit-v1.test.mjs
node scripts/crypto-entry-audit-v1.mjs --snapshot "$SNAPSHOT" --confirm-permitted --compact
node scripts/crypto-entry-audit-v1.mjs --trial "$TRIAL" --confirm-permitted --compact
```

Check the checkpoint timestamp and lagQuarters. A quarter may be due before the scheduled collection. Investigate a persistent lag or failed replay using the original runbook. Do not alter the checkpoint. To stop using this analysis, stop invoking it. Leave the prior pinned services intact.

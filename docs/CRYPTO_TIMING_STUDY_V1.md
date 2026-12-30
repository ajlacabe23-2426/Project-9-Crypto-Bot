# Intraday paper entry study

The question is whether earlier price information improves net results while keeping the existing risk policy. The separate reader never sends an order, contacts a provider, advances a checkpoint or edits the scheduled paper study. It uses finalized intraday candles. A recorded high is evidence of a price observation. It cannot establish an executable tick, spread, queue priority or exact time of a crossing.

## Rules fixed before seeing the output

Each run starts with 10,000 simulated USD and seven markets. The same bars, costs, trailing stops, five UTC session exit, cash and risk limits apply to every arm. Days count from the day of entry, so an intraday entry can have a shorter first session. Initial stop distance is two 14-day ATRs. The planned trade loss limit is 0.5% of equity, the asset cap is 10% and the total cap is 30%. Daily, weekly and peak loss triggers remain 1%, 3% and 5%. Gaps and execution costs can push actual losses past these thresholds.

| Arm | Entry observation |
| --- | --- |
| DAILY | Existing daily breakout and next opening reference |
| LAG | Same daily signal with one extra full interval before entry |
| H4 | Completed four-hour close above the fixed breakout level |
| TOUCH | Intraday high above the level, regardless of closing price |
| TREND_TOUCH | TOUCH with the asset trend check |
| BTC_TOUCH | TOUCH with the Bitcoin check |
| GUARDED | TOUCH with both checks, the designated research candidate |

For H4 and the touch variants, midnight fixes the higher of the prior 20 daily highs and the prior 50-day simple moving average. The trend check requires the last completed 50-day average to be above its value ten days earlier. Bitcoin must have finished the prior day above its own 50-day average for the Bitcoin check. All these levels use only already completed days. The current daily close never gates a touch entry.

An interval becomes observable at its end. The delayed arms wait another full source interval before simulating an opening fill. For a crossing during 10:00–10:15 UTC, the first modeled entry is at 10:30. A completed-bar reader can report that fill once the 10:30–10:45 bar has arrived. This models observation delay and does not promise a fill. A touch near midnight retains its signal level for that single scheduled attempt.

H4 and the touch variants require the opening price to remain strictly above the signal level and at most half a prior ATR above it. They skip a failed breakout or a price that has run too far. There is at most one setup per asset per UTC day. Assets carried or pending into a session cannot start another setup that day. Locks cancel waiting admissions. Current high and low cannot select a fill at that same interval's opening price. The new study refuses unpriced entry prints. Stop exits include adverse opening gaps and an alternative fill at the bar low.

## Sources and timing

The optional local Kraken ZIP reader streams only the seven markets' price records. It never extracts files. Use the full owner-readable archive and a supported patched Node runtime with Python 3. The historical comparison covers two consecutive 90-day periods ending at October 1, 2026 UTC exclusive, each with an independent 90-day warmup and cash reset. These dates overlap previously examined daily data. They are exploratory. No returns from the two blocks should be compounded.

The reader requires complete native 15-minute coverage across all markets. For absent or sparse 15-minute history it tries a separate native hourly comparison before scoring any strategy. Both execution and risk checks then run hourly. Compare each variant with its own same-resolution baseline. Corrupt data, discrepancies between aggregated intraday and daily OHLC or trade counts, or incomplete hourly coverage stop the archive study. There is no interpolation. File integrity checks cannot authenticate an exchange.

The private checkpoint reader independently verifies the operating replay. Observations before December 31, 2026 UTC are a pilot. Once the first new interval arrives it replays a fresh paper account from December 31 UTC until March 31, 2027 UTC exclusive, including partial days as they arrive. The first three observed days supply history only. Additional data past the cutoff cannot change this replay. This calculation runs on demand using the existing collector. It schedules nothing, modifies no original study and has no persistent account of its own.

## Read-only commands

Use the data owner's account in an isolated checkout. Keep all paths, ZIPs, ledgers and results private. Supply the permission flag only for permitted local data. Use the two commands independently.

```bash
node scripts/crypto-timing-review-v1.mjs --trial "$TRIAL" --confirm-permitted --compact

set -o pipefail
python3 -I scripts/crypto-timing-archive-v1.py --archive "$ARCHIVE" --confirm-permitted |
  node scripts/crypto-timing-review-v1.mjs --archive-stdin --confirm-permitted --compact
```

C/O/P counts closed, open and pending. Net includes marked liquidation costs on open positions. ExBestClosed removes the largest winning trade from closed profit only. DD measures interval drawdown, H marks a halt, and overBase/low counts losses beyond the trade budget. Baseline fee and slippage are each 25 basis points per side. Fee40 and fee80 vary the fee only. Double uses 50/50. Low uses the baseline costs with adverse stop fills. Omit the compact switch for detailed rejection counts, dates, cost cases, study digests and data hashes.

Review the fixed GUARDED arm without picking the best result afterward. Flags identify fewer than 30 base closed trades, nonpositive marked or closed profit, dependence on the best win, failure to beat both daily comparators, greater drawdown than DAILY, a trade budget overrun or a halt. These checks cover all cost scenarios. Clearing them does not demonstrate future profitability or authorize execution. A partial period cannot complete the evaluation.

Run the timing tests with `node --test tests/crypto-timing*.test.mjs` and the repository suite with `npm run check`. Discard the temporary checkout to roll back. Do not restart services, remove locks or reset the collector.

# Parallel intraday risk observation

Two independent hypothetical accounts track the same seven USD markets alongside the existing daily experiment. Each account starts at 10,000 simulated USD and has a separate adverse-fill replay. No broker, account keys, orders or dashboard changes. Both use the daily breakout and V1 risk settings, including 25 bps each for fees and slippage per side. The primary comparison is 15-minute versus hourly monitoring. The original daily service has different controls and its own start, so it is not a matched control.

## Time and data

Read the prior UTC day's validated snapshot once. Keep the last 90 daily bars as indicator warmup. Initialize in cash with no inherited signals. At bootstrap, today's already closed quarters provide context only. The first eligible signal is the next UTC daily close. A signal schedules a simulated next-session opening fill. Only a complete daily close can signal or trigger the fifth-session time exit. Daily ATR stays frozen at the prior close until the new day completes. At every completed interval the replay checks open gaps, stop touches, account thresholds and a closing-price trailing ratchet for the next interval. Intraday equity peaks and worst marked drawdown are tracked separately from completed daily return metrics. No high/low ordering, instantaneous alert, live fill, transaction priority, minimum order, or continuity guarantee is implied.

[Kraken public OHLC](https://docs.kraken.com/api-reference/market-data/get-ohlc-data) includes a forming row. Exclude it. Pace seven anonymous public requests at least 1.2s apart. Build each UTC hour from four successive 15-minute observations. Use only full hours and reject inconsistent boundaries, missing quarters or revisions in overlapping data. After outages, catch up only with verifiable overlap. Replayed fills can be known only after the corresponding bar completes. No provider attestation or point-in-time liquidity validation. Low-price stress does not bound a crash.

## Run and inspect

Use the approved commit under the same non-root operator as the source. Create a new empty private directory outside all existing data and checkout trees. Never initialize a second time or redirect the scheduled daily bot.

```sh
node --test tests/crypto-risk-v1.test.mjs tests/crypto-intraday-v1.test.mjs
node scripts/watch-crypto-intraday-v1.mjs --directory "$TRIAL" --seed-snapshot "$YESTERDAY" --confirm-permitted
node scripts/watch-crypto-intraday-v1.mjs --directory "$TRIAL" --check-only
node scripts/watch-crypto-intraday-v1.mjs --directory "$TRIAL" --confirm-permitted
```

Use the final command for future polls. Only pass the permission flag for authorized public research. A separate transient systemd timer can invoke that one-shot command at minutes 02, 17, 32 and 47 UTC. It does not survive reboot. Keep the code read-only and allow writes only in the trial directory. Limit runtime, memory, concurrency and privileges. Check the timer's last and next timestamps, service result and actual state. The --check-only exit codes are 0 for current, 2 for stale and 1 for refused. A newly closed quarter will be stale until the next poll. There is no external alert delivery. Check the normal and stressed ledgers in intraday.json, including SCREEN events and stop overruns. No automated strategy selection.

## Recovery

Only one writer. Save both arms together using a private file, fsync, atomic rename and directory sync. Replay stored history and check the envelope before every update. Checksums detect corruption and cannot protect against a malicious data owner. A leftover lock or staging file, divergence, missing history, over 366 days or a 64 MB file bound requires review. Do not delete locks automatically. Preserve the prior file and verify writer absence before any manual recovery. Never reset an emergency halt to continue the trial. If the independent experiment needs to be suspended, stop only its timer and allow any active run to finish. Keep evidence private. The legacy system is unchanged.

# Daily BTC and ETH paper journal

This optional Ubuntu job observes the two public Kraken USD spot markets. It can only request public OHLC data. It has no account, keys, exchange order path, inbound port, web server or connection to the synthetic workstation ledger. All results are local hypothetical observations. The production gate stays NO_GO.

## Start and verify

Use an unprivileged account on the research VPS and a clean, dedicated checkout of the reviewed commit. Keep the existing historical worktree intact. The wrapper looks first for the project Node bootstrap in the user's home, then a supported Node on PATH. It requires Bash, Git, flock and active Ubuntu cron for scheduling. Use a trustworthy UTC-synchronized clock and a private local filesystem. Review source permissions before collecting data.

From that checkout, check the revision and run the offline tests. No package install is needed.

```bash
git rev-parse HEAD
git status --short
node --test tests/crypto-paper-observer.test.mjs tests/crypto-historical-study.test.mjs tests/kraken-public-ohlc.test.mjs
```

Run the following commands individually as needed.

| Command | Effect |
| --- | --- |
| `bash deploy/digitalocean/paper.sh once` | Perform one public data check and initialize or update the private journal. No scheduling. |
| `bash deploy/digitalocean/paper.sh start` | Check cron, run immediately, then register one user job at minute 07 each hour with the current Git revision. An initial failure prevents a new schedule. |
| `bash deploy/digitalocean/paper.sh status` | Show the visible schedule, latest scheduled attempt if any, and an offline journal summary. |
| `bash deploy/digitalocean/paper.sh stop` | Pause scheduled runs and remove the marked job. Keep the journal and unrelated cron entries. This does not interrupt a run already holding the lock. |

Close the SSH session after start. Reconnect after the next scheduled minute, check status and inspect `~/.project9-crypto-paper/latest-check.log` for the latest UTC attempt and its result. Expect RECORDED once per completed UTC day and ALREADY_RECORDED on repeated checks. A visible schedule alone cannot establish successful unattended execution. Verify `current`, the recorded date, both pairs and zero real orders. Verify a new UTC day increments the count only once. No qualifying setup means zero new windows. A current journal can coexist with a failed later poll. Check the log separately. There is no external alerting.

## Model and failure policy

- Each check reads both pairs. [Kraken OHLC](https://docs.kraken.com/api-reference/market-data/get-ohlc-data) includes an unfinished last interval. Only yesterday's complete UTC candle may be added. The first check records that single day. The earlier 49 daily bars supply context only.
- The [existing fixed rule](LOCKED_DAILY_BREAKOUT_V1.md) uses a 50-day average and the prior 20 highs. The modeled entry is the next day's opening reference, recorded only after that bar closes. That open normally predates the poll. It is a retrospective benchmark, never an asserted fill. Exit uses day five's close. Both sides model 10 basis points each of fees and adverse slippage. One window per pair may be pending. A new window may begin at the prior exit close.
- The journal does not model position sizes, account balances, intraday stops, order books or achievable returns. It creates no trade instructions. Source rights and authenticity remain unverified. Do not redistribute the data.
- Each daily row in `~/.project9-crypto-paper/journal.sqlite` holds both decisions, their retrieval times, a digest per 50-bar input, necessary price references, revision and a chained checksum. It stores no full candle archive. Offline replay checks record consistency and reconstructs outcomes. It cannot independently re-create source inputs, authenticate data, or detect all forms of deletion or intentional tampering.
- A rejected response, stale day, day rollover between requests, invalid input or revision of the previous 50-bar decision window while still available prevents a partial advance. Cron retries hourly. Missed days interrupt pending windows and increase the gap count. They never generate retroactive setups or returns.
- Use stop before changing revisions, restoring evidence or editing user cron. Avoid concurrent manual crontab edits. On errors preserve the full private state directory, including any SQLite side files, while stopped. Inspect clock, cron, commit and log. Restore a known-good compatible backup only after investigation. Do not delete the database to clear a failure. The initialized marker prevents automatic recreation after database loss. Resume with start and verify a subsequent scheduled poll.

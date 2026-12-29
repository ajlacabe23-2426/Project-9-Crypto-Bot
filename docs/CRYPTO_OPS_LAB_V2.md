# Private paper operations and study

V2 joins the daily read-only viewer with the separate V1 interval ledgers. The daily writer and experiment settings do not change. Code and one dedicated private health folder must sit outside the three data roots. No real orders or exchange credentials. Unmerged research only.

## Operator checks

Run as the operator in the pinned, clean checkout with patched Node. Use absolute owned paths. Do not seed either account again.

```sh
node --test tests/crypto-{ops-v2,dashboard-v1,intraday-v1,risk-v1}.test.mjs
node scripts/watch-crypto-intraday-v1.mjs --directory "$TRIAL" --check-only
node scripts/crypto-study-v2.mjs --snapshot "$SNAPSHOT" --confirm-permitted
node scripts/crypto-health-v2.mjs --directory "$DAILY" --snapshotDirectory "$DATA" --trial "$TRIAL" --health "$HEALTH" --check
node scripts/serve-crypto-dashboard-v1.mjs --cycle-dir "$DAILY" --snapshot-dir "$DATA" --trial "$TRIAL" --health "$HEALTH"
```

Only the last command serves the viewer, on loopback 9189. Use a private interactive SSH tunnel with matching ports. Keep the session fragment secret. Close the tab before disconnecting. The original 9179 viewer remains separate. A connected tab polls every minute. Browser notifications are optional while connected. The last 50 watchdog transitions persist in the health folder. No remote messaging provider. Treat a missing or overdue heartbeat as a fault. If the machine or both timers are down there is no independent off-host alarm.

## Schedule and recovery

Generate the four unit texts individually with the operator account using `node scripts/render-crypto-units-v2.mjs KIND "$CODE" "$NODE" "$TRIAL" "$DAILY" "$DATA" "$HEALTH"`. KIND is risk.service, risk.timer, health.service or health.timer. Review the text, check each against the expected paths and install as project9-risk-v2.service, project9-risk-v2.timer, project9-health-v2.service and project9-health-v2.timer. Verify with systemd-analyze. Neither timer replaces the daily cycle. Stop only the old transient intraday timer between runs, confirm no writer, and enable both new timers. Start the health check after verifying the new writer. Read systemctl show and journalctl for all three jobs. Risk has bounded 90-second retries. A final failure requests an immediate health check. The five-minute monitor also checks the original daily service. Only the risk service may write the trial, only health may write the receipt.

Persistent calendar timers catch missed activations on boot. Each retry resumes the same checkpoint and verifies overlap. With no valid overlap, failed replay, orphan lock, partial stage or unsafe permissions, stop for manual investigation. Preserve all files and evidence. Never reset a halt or fabricate missing sessions. Keep the previous pinned checkout. To roll back, disable the two new timers, let running writes finish, check no lock, validate the same ledger with the previous reader and restore just the earlier intraday timer. Do not run two writers. Leave the prior daily job alone.

## Reading the results

Risk uses the last complete interval. Exposure is marked after modeled liquidation costs. The available budget subtracts existing mark-to-stop reservations from the tightest remaining day, week and peak allowance. It is zero while blocked. The per-trade target, leverage-free position caps and dynamic stop are additional constraints. Prices can gap past every threshold. After a quarter closes the normal collection grace is five minutes. Older data is suppressed. Screen rows show eligible markets and both daily predicates. Trade and lock events retain their reason and interval start in UTC. Win rate counts positive net results among closed trades. Profit factor divides positive net gains by absolute net losses. Undefined statistics show a dash.

Tests uses verified snapshot hashes without authenticating the provider. It compares the daily engine, risk engine, daily low fill stress, fee-adjusted BTC buy and hold and flat cash. Each cost setting applies both a fee and adverse slippage per side. Continuous runs start after 90 days. Fixed 90-day rolling history precedes each disjoint 90-day test, aligned to the end. A short initial remainder stays in the continuous run. No parameter selection. The final block was already inspected and cannot establish unseen performance. Fresh capital in each fold means the windows must not be compounded. Market groups use prior BTC closes, ±10% over 30 sessions. Group BTC averages are gross close-to-close. The crash drill uses engineered data separately. Model comparisons assume hypothetical liquidity. A broker, public site and live release are out of scope.

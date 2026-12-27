# V4.2 — Durable offline crypto paper lifecycle candidate

**Research-only historical completed-bar paper replay, no brokerage or automatic live trading; NO_GO.** Distinct from the existing observer and its persistent data. This is a manually invoked CLI that carries pending simulated order intents, existing positions, cash, journal and halt across invocations. It does not obtain new market data, run a scheduler, execute an order at a real-time opening price or dispatch to a broker. A next-open fill is recognized retrospectively only when that day's complete permitted bar has been supplied. It is not prospective validation.

## State machine and invariants

- Reuse the V4 strategy and shared admission/close valuation core. Finite V4 backtests retain their original tail censor. Paper replay retains final-close pending intents and still-open holdings instead of pretending future prices or forced exits exist.
- One signal per eligible asset/close; next completed day's open admits or rejects the pending intent, fixed hold exit at completed close. Existing positions share cash, fee and adverse slippage, no borrowing, no same-asset overlap. A permanent drawdown halt refuses new admissions and preserves previously scheduled exits. Liquidation equity includes open mark; trade counts/expectancy/profit factor use closed trades only.
- Manual advance requires exact model, permitted local archive pair list, complete-through date equal to requested end, and a private state directory separate from any observer. It replays from the frozen warmup/evaluation start over the entire prefix. The normalized prior prefix and entire saved report must reproduce exactly before accepting appended bars. Stale dates, revised historical prices/volume, changed parameters, invalid inputs, gaps and corrupt checkpoints fail closed. Same-date intact replay is ALREADY_APPLIED with no file rewrite or new fill. No automatic halt reset or automatic candidate selection.
- Single local writer uses an exclusive directory lock; mode 0700 directory, mode 0600 file, unique exclusive temporary file, fsync then atomic rename and directory fsync. Local POSIX filesystem assumption. Orphan lock after unclean exit is fail-closed; do not automatically remove it. Operator must establish that no process holds the lock and preserve evidence before recovery. No malicious-user protection or cryptographic signature; history is verified against supplied archives, not exchange authenticity. No raw archive bytes retained; normalized prefix hashes are embedded. Maximum state 64 MiB, full replay cost grows with history, no compaction. No actual wall-clock freshness test, systemd timer, network, broker, automated recovery, deployment or service mutation in this increment.

## CLI acceptance (existing permitted archives, archived dates only)

Run in an isolated checkout from a patched supported Node runtime. The following uses an unused private directory and the existing BTC/ETH archive with the breakout control as an experimental paper model, not selected for live profitability.

```bash
node --test tests/crypto-paper-state-v1.test.mjs
STATE=$(mktemp -d "$HOME/project9-paper-replay-XXXXXXXX")
for END in 2023-01-01 2023-01-02 2023-01-02 2023-01-03; do
  node scripts/advance-crypto-paper-v1.mjs \
    --archive-dir "$HOME/crypto-research-v2/datasets" \
    --state-dir "$STATE" --pairs BTC/USD,ETH/USD \
    --from 2020-01-01 --evaluation-from 2023-01-01 \
    --through "$END" --completed-through "$END" \
    --model BREAKOUT --confirm-permitted
done
```

Expected statuses INITIALIZED, ADVANCED, ALREADY_APPLIED, ADVANCED. No real orders, no observer writes. At any date the hypothetical trade journal is available inside private paper.json. Actual market-data inspection, source updates, temporal freshness, forced crash recovery, service monitoring and independent prospective validation remain separate milestones. If input history is revised, refuse to overwrite the checkpoint; preserve it for review. Never manually edit cash or position fields.

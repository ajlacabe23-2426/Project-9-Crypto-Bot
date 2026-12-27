# One-shot prospective paper research cycle V1

This operator-invoked command couples the accepted public snapshot store to a separate persistent paper ledger. It is not a scheduler, real-time fill engine, deployment, or live order system. Research only; NO_GO.

First invocation freezes the current UTC day as evaluation start (signals after that day's completion only), model, seven pairs, public snapshot directory, and modeled fee/slippage per side. Defaults are intentionally conservative 25 bps each; the operator must explicitly name a model. No automatic selection or optimization. The existing historical checkpoints are not reused.

```sh
node scripts/run-crypto-paper-cycle-v1.mjs --cycle-dir /private/unused/cycle --snapshot-dir /private/existing/snapshot-store --evaluation-from "$(date -u +%F)" --model BREAKOUT --fee-bps 25 --slippage-bps 25 --confirm-permitted
```

On future invocations omit the initialization options and use the same two directories and permission. Initial status WAITING_FOR_FIRST_COMPLETED_DAY has no paper state. Only after the first completed evaluation day is available does the ledger initialize. Same-day repeats verify the snapshot and ledger and return ALREADY_APPLIED once the ledger has that day. Pipeline refuses backdated initialization, changed config, stale or skipped evaluation day (no retrospective catch-up), data corrections and lock contention. Acquisition may publish a valid immutable snapshot before a later paper failure; a same-day retry verifies and uses it without duplicate paper fills. A missing day or a latched risk halt is not auto-reset.

Private config and latest health files use fsync + rename, with a dedicated outer lock and existing inner locks. health.json shows the most recent attempt including failures after config is accepted; it is not an append-only operational audit. Data generations and ledger journals remain available. Files and their parent directories are operator-owned trusted local POSIX storage. Review any orphan locks after establishing no writer is active; do not automatically remove them or edit state. Actual abrupt process death/power loss has not been injected. If a prospective day is missed, preserve this run, mark it interrupted and get operator review before a separate new experiment. Observe several days and validate stale-data/clock/health behavior before proposing a timer. Public data permission is operator-declared; modeled fills recognized retrospectively from completed daily bars are not venue execution or price guarantees. No credentials, orders, services or main changes.

# Project 9 paper supervisor V1

Linux candidate for the existing prospective paper cycle. Production gate stays NO_GO. The strategy, risk limits, candle validation and ledger format stay frozen. There is no broker, live flag, secret, alert destination or scheduler change in this patch.

## Acceptance without touching the running service

Use the reviewed commit in an isolated checkout as a non-root account on Linux, with Python 3.10+ and a supported patched Node on PATH. Use the same Node installation for the test runner and subprocesses.

```sh
umask 077
node --test tests/crypto-paper-supervisor-v1.test.mjs
```

Expect nine passes and no skips on Linux. These tests create disposable private directories and replace the public feed with synthetic candles. They kill a test process during ingestion and after ledger publication. The retry after publication must report ALREADY_APPLIED with byte-identical ledger content. Also check the retry ceiling, private failure receipts, ordinary provider refusal, live and legacy locks, reboot, PID reuse, unsafe roots, missed dates and inherited file descriptors.

## Read-only health check

Set CYCLE and DATA to the two existing private absolute directories. Run under their owner. No report directory or data permission flag is needed.

```sh
python3 scripts/supervise-crypto-paper-v1.py --cycle-dir "$CYCLE" --snapshot-dir "$DATA" --check-only
```

This invokes the read-only inspector from the operations branch. It does not fetch prices, acquire or clear locks, advance state or create receipts. Healthy, waiting for first completion and awaiting the scheduled window exit 0. An unresolved lock, overdue day (00:30 UTC threshold), failed cycle or inconsistent state emits P9_PAPER_ALERT to standard error and exits 2. An active writer can transiently cause a lock warning. Check again once it exits. A separate monitor must invoke this check to detect silent failures. Inspect the detailed local report with the operations CLI if needed. Keep it private.

## Supervised writer for separately approved testing

Use dedicated disposable state first. Never run against roots also used by a legacy CLI or timer. Do not invoke the internal worker directly. The existing VPS timer stays pinned until separate acceptance and approval. REPORTS must already be an empty or dedicated private directory outside both existing roots. All three directories must be owned by the service account, canonical, disjoint and private (0700). Require trusted parent paths, a local Linux filesystem with flock and fsync, the same PID namespace and visible procfs. Avoid network mounts, changing root inodes, untrusted writers and untrusted Node preload options.

```sh
python3 scripts/supervise-crypto-paper-v1.py \
  --cycle-dir "$CYCLE" --snapshot-dir "$DATA" --report-dir "$REPORTS" \
  --confirm-permitted --retry-crash
```

The supervisor locks both existing root directories in stable order. The worker inherits the descriptors so the gates survive supervisor death until the worker exits. Only the managed worker adds identity markers. The next supervised invocation may reclaim complete markers for a confirmed absent writer on the same boot and PID namespace. PID reuse, a mismatched owner, empty or partial locks, staging residue and missed prospective dates require review. No lock age guessing or backfill. Crashes inside marker creation or removal can leave a partial lock.

The optional --retry-crash flag allows one immediate same-UTC-day retry after worker SIGKILL with matching markers. A second crash, timeout, provider rejection, or ordinary error stops the attempt. To stop intentionally, stop the entire service group. Each worker has a 220-second limit. Allow for two workers plus 45 seconds of verification and shutdown overhead if enabling retries. Check service timeout, permissions, procfs access, and disk space before any rollout.

Success requires matching persisted health, the expected UTC boundary and an independent read-only inspection including deterministic replay when a checkpoint exists. One private JSON file records each completed supervisor attempt, including worker count and recovered locks. OK exits 0. REVIEW_REQUIRED exits 2 and emits P9_PAPER_ALERT. Recovery success emits P9_PAPER_RECOVERED. Usage errors exit 2. Setup or receipt failures exit 1. A killed supervisor can leave no receipt or a temporary file. Messages are local stderr events and only reach the journal if captured. No email, text or webhook is sent.

## Review and rollback

If a check fails, preserve the receipts, health, snapshots, ledger, locks and service journal. Confirm any writer has stopped before operator investigation. Never remove locks based on elapsed time or reset the experiment to fill missed days. Verify the state with the read-only inspector. A post-write verification failure may leave an already committed checkpoint. Inspect before any retry.

Discard the isolated checkout to abandon this candidate. After any separately authorized rollout, stop the managed process group, review all locks and staging artifacts under exclusive access, and verify the prior pinned reader against the retained state before restoring the old service. Do not roll back a ledger by copying an older file over it. Power loss, real-feed failures, sandbox compatibility, the first unattended cycle and profitability require separate evidence.

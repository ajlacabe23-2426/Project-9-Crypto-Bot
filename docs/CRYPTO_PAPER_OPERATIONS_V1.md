# Prospective paper operations V1 — read-only monitor and recovery acceptance

Additive to frozen cycle V1. Does not alter the paper engine, scheduler, frozen experiment, public feed or ledger. No broker, credentials, real orders, deployment or production gate change. NO_GO.

Run from a separate candidate checkout as the state owner, using the existing private cycle and snapshot roots:
    
    node scripts/inspect-crypto-paper-operations-v1.mjs --cycle-dir /private/cycle --snapshot-dir /private/snapshots

Optional standalone HTML dashboard (private output, no web service, network, script or external assets):

    umask 077
    node scripts/inspect-crypto-paper-operations-v1.mjs --cycle-dir /private/cycle --snapshot-dir /private/snapshots --html > /private/report.html

Report exit codes: 0 healthy/waiting, 2 review/locked, 1 invocation error. Run separately from the writer, e.g. after the scheduled 00:15 UTC cycle; 00:30 UTC is the provisional monitoring deadline, not a permission to backfill. Use actual clock. No service or alert delivery is installed by this increment. Report is point-in-time, with race checks, and assumes a trusted local filesystem/state owner. JSON includes the entire verified prospective curve; HTML displays the latest 30 daily rows and closed trades. A stale but reproducible ledger may be shown with an explicit review status, never as a current healthy result. Unknown/unsafe state suppresses performance. No source authenticity or profitability inferred.

## Crash recovery

Existing V1 uses empty directory locks, without PID/boot identity. It cannot distinguish a live process from an abandoned lock. Never delete locks on a timeout or from a background monitor. This candidate detects the lock and refuses; a regression test actually SIGKILLs a child after entering acquisition, waits for death, removes only the empty locks in disposable roots, then demonstrates same-day exact-once advance with unchanged duplicate checkpoint bytes.

If an operator sees LOCKED_OR_INTERRUPTED:
1. Inspect the existing service and journal. If recovery is required, stop/disable the *paper* timer/service intentionally, establish exclusive access to both roots, and independently verify all manual writers have terminated. Do not touch the historical observer or other bot.
2. Preserve a private copy of both roots, including locks, stages, and temporary files. Inspect the exact interruption and verify no live writer. Do not remove ambiguous data, modify config, reset the halt or edit cash/trades. Empty orphan locks may be removed with rmdir only after exclusive access is established; nonempty or unexpected files/stages need manual review and a separate explicit recovery decision. Never recursively delete the root.
3. Re-run the monitor to identify mismatched receipts/snapshots. If still within the same eligible UTC day, use the existing cycle with the unchanged frozen config and roots; it verifies its historical prefix and returns ALREADY_APPLIED if already committed. If a prospective day was missed, preserve the interrupted experiment and do not reconstruct a retrospective fill. Re-enable the existing timer only after operator authorization.
4. Inspect the resulting report (ledger, snapshot, receipt, NO_GO) and journal. Do not claim successful production execution.

No automatic orphan-lock reclamation, power-loss guarantee, externally delivered alert, independent security review, browser acceptance or actual VPS runtime acceptance is claimed by these tests. Further automation needs a separately validated single-writer lease protocol or systemd supervision, not inferred process ownership.

# Project 10 — Equity research and capital-protection candidate

Task ID: P10-EQUITY-RESEARCH-2027-01-02
Status: VERIFYING — historical profitability pending
Risk tier: TIER_2
Base: main at 857c57ac22b30a2f57804df332ad2357449ae772

Scope: independently test daily regime-following on fixed broad U.S. equity ETFs and a separate capital-protection overlay. The subproject is standard-library-only, no broker execution, no orders, no service, no deployment. The read-only data adapter uses explicit Project 10 paper environment variables to retrieve historical data and a paper calendar. The shared repo and VPS do not imply a shared runtime.

Isolation: do not modify crypto code, root task ownership, credentials, Project 9 configuration, running processes, timers, state, or broker orders. The root task remains VERIFYING and is not altered. Never commit downloaded data, API keys, logs or results. Only creating an isolated branch and a draft review is in scope. Because this repository is public, publishing the Project 10 candidate requires the user's specific confirmation.

Mechanics gates: Python unit tests (including no-lookahead, friction, drawdown latch, loss reset, sizing and fail-closed prerequisites), syntax check, source and output isolation, unchanged Project 9 files, repository security scan, existing repository regression suite. Historical Alpaca backtests and shared-account coordinator validation remain NOT_RUN/pending. Actual market data provenance and quote-level execution are unverified. No live capital.

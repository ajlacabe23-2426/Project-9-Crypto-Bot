# DigitalOcean crypto research VPS

This setup runs one-shot, read-only historical studies on an Ubuntu VPS. It opens no inbound ports and runs no web server, scheduler, broker connection or live orders. Keep SSH restricted to your existing administrator account and key.

## Requirements

Use the existing `botadmin` account on `crypto-bot-paper`. Git, curl and xz are required. The optional bootstrap script installs the pinned official Node.js release into the current user’s home and verifies its archive checksum over HTTPS. Check with `git --version`, `node --version` and `npm --version`. No API key is required. Do not put exchange secrets in this repository.

## Install the research candidate

From your Mac, connect to the VPS with your existing SSH key. Run the following on the VPS as `botadmin` after the candidate branch is available on GitHub.

```bash
git clone --branch feat/digitalocean-crypto-research-vps --single-branch https://github.com/ajlacabe23-2426/Project-9-Crypto-Bot.git ~/project9-crypto-research
cd ~/project9-crypto-research
bash deploy/digitalocean/bootstrap-node.sh
export PATH="$HOME/.local/opt/node-v24.22.3-linux-x64/bin:$PATH"
node --version
npm run check
```

The PATH example is for x86-64. On ARM64, use `node-v24.22.3-linux-arm64` as printed by the bootstrap. The checksum is downloaded from the same HTTPS origin; independent signature verification is still recommended for hardened installations.

The checkout is separate from any existing worktree. Review the branch and test results before use. If the directory already exists, inspect it before cloning or use its existing checkout after reviewing its state.

## Run studies

```bash
bash deploy/digitalocean/run-research.sh BTC/USD
bash deploy/digitalocean/run-research.sh ETH/USD
```

Each run makes one public Kraken OHLC request and stores a private JSON report and commit ID under `.data/digitalocean-research/`. No raw candle archive is saved. The study fails if the feed is stale, incomplete, gapped or malformed. A lock prevents concurrent runs. If a lock remains after an interrupted process, inspect for an active process before removing the lock directory.

## Study design and limits

The fixed historical hypothesis uses daily closes above the 50-day mean and the previous 20-day high. It models entry at the next daily open and exit at the fifth subsequent close. Windows do not overlap within each phase. After 49 warmup days, 50% of observations are development, 25% validation and 25% holdout. Complete windows stay inside each phase. A fixed periodic exposure provides a comparison. The report includes 0, 10, 25 and 50 basis-point fees and adverse slippage per side.

Results are individual hypothetical window returns, with no portfolio compounding, position sizing, intraday risk, spread depth or verified fills. Kraken data is venue-specific and its authenticity and usage rights require independent review. The public OHLC endpoint provides limited recent history. Reports contain a hash of the inspected candles, but the moving endpoint cannot reproduce old inputs exactly without a separately authorized archive. Capture a licensed, versioned archive before a reproducibility or deployment decision. A small holdout sample cannot establish an edge.

The production gate remains `NO_GO`. Any future paper or live execution requires separate design, testing and authorization. Do not expose the existing local workstation through a public reverse proxy.

## Maintenance

To use a newer reviewed candidate, inspect its changes and run `git fetch` followed by a deliberate fast-forward update on a clean checkout. Reports are ignored by Git. Back up private reports only to an approved location. This setup creates no DigitalOcean resources or paid services.

For a separate opt-in forward journal using both markets, see the [paper observer runbook](CRYPTO_PAPER_OBSERVER.md). The historical commands above remain one-shot.

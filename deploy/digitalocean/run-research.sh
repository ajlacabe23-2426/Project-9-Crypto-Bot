#!/usr/bin/env bash
# One-shot research only. No daemon, public listener, account keys or orders.
set -euo pipefail
umask 077
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root"
pair="${1:-BTC/USD}"
case "$pair" in BTC/USD|ETH/USD) ;; *) echo "Use BTC/USD or ETH/USD" >&2; exit 2 ;; esac
node --input-type=module -e "import {assertPatchedNodeRuntime} from './src/runtime-security.mjs'; assertPatchedNodeRuntime()"
command -v git >/dev/null
sha="$(git rev-parse --verify HEAD)"
if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
  echo "Tracked files have local changes. Use a clean checkout for research." >&2
  exit 1
fi
dir="$root/.data/digitalocean-research"
mkdir -p "$dir"
chmod 700 "$root/.data" "$dir"
lock="$dir/.lock"
if ! mkdir "$lock" 2>/dev/null; then echo "Another run is active or a stale lock needs review." >&2; exit 1; fi
tmp=""
cleanup(){ [[ -z "$tmp" ]] || rm -f "$tmp"; rmdir "$lock"; }
trap cleanup EXIT
tmp="$(mktemp "$dir/.report.XXXXXXXX")"
node scripts/research-crypto-history.mjs "$pair" > "$tmp"
node --input-type=module -e 'import fs from "node:fs";const r=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));if(r.productionGate!=="NO_GO"||r.realOrdersCreated!==0)throw Error("Unexpected research boundary");' "$tmp"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
name="${pair%/*}-$stamp-${sha:0:12}-$$.json"
printf '%s\n' "$sha" > "$tmp.sha"
mv "$tmp" "$dir/$name"
mv "$tmp.sha" "$dir/$name.commit"
tmp=""
printf 'Research report: %s\n' "$dir/$name"

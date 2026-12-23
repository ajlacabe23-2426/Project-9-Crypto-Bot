#!/usr/bin/env bash
# Install the project's pinned official Node.js release for the current user.
set -euo pipefail
umask 077
version=24.22.3
case "$(uname -m)" in
  x86_64) arch=x64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) echo "Unsupported CPU architecture" >&2; exit 2 ;;
esac
if [[ "$(id -u)" == 0 ]]; then echo "Run as the unprivileged research user." >&2; exit 1; fi
command -v curl >/dev/null || { echo "curl is required." >&2; exit 1; }
command -v xz >/dev/null || { echo "xz is required." >&2; exit 1; }
base="$HOME/.local/opt"
name="node-v$version-linux-$arch"
mkdir -p "$base"
if [[ -e "$base/$name" ]]; then
  echo "Already present: $base/$name. Inspect it before replacing." >&2
  exit 1
fi
tmp="$(mktemp -d "$base/.node-download.XXXXXXXX")"
trap 'rm -rf "$tmp"' EXIT
url="https://nodejs.org/dist/v$version"
curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location "$url/$name.tar.xz" -o "$tmp/$name.tar.xz"
curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location "$url/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
(cd "$tmp" && grep -F "  $name.tar.xz" SHASUMS256.txt | sha256sum --check --strict -)
tar -xJf "$tmp/$name.tar.xz" -C "$tmp"
"$tmp/$name/bin/node" --version
mv "$tmp/$name" "$base/$name"
printf 'For this shell, run: export PATH="%s/%s/bin:$PATH"\n' "$base" "$name"

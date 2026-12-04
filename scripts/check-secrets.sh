#!/usr/bin/env bash
# Secret scan over every commit in a range: bash scripts/check-secrets.sh <base> <head>
#
# Runs gitleaks over each commit in <base>..<head>, so a secret added in one
# commit and removed in a later one is still found. CI runs it on every pull
# request with the PR's base and head. scripts/check-credentials.sh stays the
# fast local check; it reads only the files changed in the working tree.
#
# Pinned: gitleaks 8.30.1, one archive per supported platform, keyed by
# `uname -s`-`uname -m`:
#   Linux-x86_64   gitleaks_8.30.1_linux_x64.tar.gz
#   Darwin-arm64   gitleaks_8.30.1_darwin_arm64.tar.gz
#   Darwin-x86_64  gitleaks_8.30.1_darwin_x64.tar.gz
# Each SHA-256 in pin_for below is the one in the release asset
# gitleaks_8.30.1_checksums.txt, read at the source by the coordinator: the
# Linux one on 2026-11-16 (decision H0.1-net on #182), the two Darwin ones on
# 2026-11-17 (#226). Any other host fails. A mismatch is a hard failure and
# nothing in the archive runs, so an archive for another platform is never
# scanned with. To move a pin, change the version and every checksum together,
# all read from the release.
#
# The checksum is computed with sha256sum, or with `shasum -a 256` where
# sha256sum is absent (stock macOS). A host with neither fails.
#
# What gitleaks does not catch: a secret with no rule in .gitleaks.toml or the
# gitleaks defaults, including a password or key with no known prefix and too
# little entropy to pass a generic rule; a secret in a commit message, since
# only the diffs are scanned; a secret in a binary file; and a secret that is
# already in <base>, which is outside the range.
#
# Output names each finding's commit, file and rule, never the secret. Exits 1
# on any finding and on any failure to scan.
#
# `bash scripts/check-secrets.sh --pin` prints "<archive> <sha256>" for this
# host and exits, so the tests download the archive this script will accept.
#
# GITLEAKS_ARCHIVE  a local copy of the archive to use instead of downloading.
#                   It is checked against this host's SHA-256 the same way. A
#                   path that does not exist fails; it does not fall back to a
#                   download.
# REPO_ROOT         the repository to scan (default: the current directory).
set -uo pipefail

PINNED_VERSION=8.30.1
SUPPORTED="Linux-x86_64, Darwin-arm64, Darwin-x86_64"

# pin_for <uname -s>-<uname -m> — prints "<archive> <sha256>"; returns 1 for any other host.
pin_for() {
  case "$1" in
    Linux-x86_64)  echo "gitleaks_${PINNED_VERSION}_linux_x64.tar.gz 551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb" ;;
    Darwin-arm64)  echo "gitleaks_${PINNED_VERSION}_darwin_arm64.tar.gz b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5" ;;
    Darwin-x86_64) echo "gitleaks_${PINNED_VERSION}_darwin_x64.tar.gz dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709" ;;
    *) return 1 ;;
  esac
}

HOST="$(uname -s)-$(uname -m)"
if ! pin=$(pin_for "$HOST"); then
  echo "FAIL  No gitleaks archive is pinned for this host, $HOST. Supported: $SUPPORTED."
  exit 1
fi
PINNED_ARCHIVE=${pin% *}
PINNED_SHA256=${pin#* }
URL="https://github.com/gitleaks/gitleaks/releases/download/v$PINNED_VERSION/$PINNED_ARCHIVE"

if [ "$#" -eq 1 ] && [ "$1" = "--pin" ]; then
  echo "$pin"
  exit 0
fi

SELF_DIR="$(cd "$(dirname "$0")" && pwd -P)"
CONFIG="$SELF_DIR/../.gitleaks.toml"

if [ $# -ne 2 ]; then
  echo "usage: bash scripts/check-secrets.sh <base> <head>" >&2
  echo "       bash scripts/check-secrets.sh --pin" >&2
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  sha256() { sha256sum "$1"; }
elif command -v shasum >/dev/null 2>&1; then
  sha256() { shasum -a 256 "$1"; }
else
  echo "FAIL  Neither sha256sum nor shasum is on PATH; cannot check the gitleaks archive."
  exit 1
fi
base_ref=$1
head_ref=$2

[ -n "${REPO_ROOT:-}" ] && { cd "$REPO_ROOT" || exit 1; }
for ref in "$base_ref" "$head_ref"; do
  if ! git rev-parse --verify --quiet "$ref^{commit}" >/dev/null; then
    echo "FAIL  Cannot resolve '$ref' to a commit in $(pwd -P)."
    exit 1
  fi
done
if [ ! -f "$CONFIG" ]; then
  echo "FAIL  No gitleaks config at $CONFIG."
  exit 1
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

if [ -n "${GITLEAKS_ARCHIVE:-}" ]; then
  if [ ! -f "$GITLEAKS_ARCHIVE" ]; then
    echo "FAIL  GITLEAKS_ARCHIVE=$GITLEAKS_ARCHIVE does not exist."
    exit 1
  fi
  archive=$GITLEAKS_ARCHIVE
else
  archive="$TMP/$PINNED_ARCHIVE"
  if ! curl -fsSL --max-time 120 -o "$archive" "$URL"; then
    echo "FAIL  Could not download $URL."
    exit 1
  fi
fi

actual=$(sha256 "$archive" | cut -d' ' -f1)
if [ "$actual" != "$PINNED_SHA256" ]; then
  echo "FAIL  SHA-256 mismatch for $archive: expected $PINNED_SHA256, got $actual. Not scanning."
  exit 1
fi

if ! tar -xzf "$archive" -C "$TMP" gitleaks; then
  echo "FAIL  Could not extract gitleaks from $archive."
  exit 1
fi

commits=$(git rev-list --count "$base_ref..$head_ref")
echo "scanning $commits commit(s) in $base_ref..$head_ref with gitleaks $PINNED_VERSION"

report="$TMP/report.json"
"$TMP/gitleaks" git --no-banner --redact --config "$CONFIG" \
  --log-opts="$base_ref..$head_ref" \
  --report-format json --report-path "$report" --exit-code 1 . > "$TMP/gitleaks.log" 2>&1
rc=$?

if [ $rc -ne 0 ] && [ $rc -ne 1 ]; then
  echo "FAIL  gitleaks exited $rc:"
  sed 's/^/      /' "$TMP/gitleaks.log"
  exit 1
fi
if [ ! -f "$report" ]; then
  echo "FAIL  gitleaks exited $rc and wrote no report."
  exit 1
fi

# Print commit, file and rule only. The Secret and Match fields are never read.
if ! findings=$(node -e '
  const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")) || [];
  for (const f of r) console.log(`FAIL  commit ${f.Commit} file ${f.File} rule ${f.RuleID}`);
' "$report"); then
  echo "FAIL  Could not read the gitleaks report."
  exit 1
fi

if [ -n "$findings" ]; then
  printf '%s\n' "$findings"
  echo "FAIL  $(printf '%s\n' "$findings" | wc -l | tr -d ' ') finding(s) in $base_ref..$head_ref"
  exit 1
fi
if [ $rc -ne 0 ]; then
  echo "FAIL  gitleaks exited $rc with an empty report:"
  sed 's/^/      /' "$TMP/gitleaks.log"
  exit 1
fi
echo "PASS  no secrets in $base_ref..$head_ref"

#!/usr/bin/env bash
# Fixture test for scripts/check-secrets.sh: the gitleaks archive is checked
# against the SHA-256 pinned for the host's platform before anything runs, and a
# secret added in one commit and removed in a later one fails the range, naming
# the commit, the file and the rule but never the secret.
#
# The scan checks need the real gitleaks archive for this host, named by
# `check-secrets.sh --pin`. GITLEAKS_ARCHIVE names a local copy; without one the
# test downloads it once. With neither, the scan checks are skipped and the
# tally line says so. The checksum and platform checks always run.
#
# The seeded token is built at runtime, so this file holds no literal secret.
set -uo pipefail
cd "$(dirname "$0")"
. ../../plugins/fleet/tests/lib.sh

SCRIPT="$(cd .. && pwd -P)/check-secrets.sh"
assert_file "$SCRIPT" "scripts/check-secrets.sh exists"

PINNED_VERSION=8.30.1
# The pins, as read from gitleaks_8.30.1_checksums.txt (#226). The Linux one is
# the pin the script carried before it pinned per platform.
PINS="Linux-x86_64 gitleaks_${PINNED_VERSION}_linux_x64.tar.gz 551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
Darwin-arm64 gitleaks_${PINNED_VERSION}_darwin_arm64.tar.gz b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5
Darwin-x86_64 gitleaks_${PINNED_VERSION}_darwin_x64.tar.gz dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709"

assert_nonempty "$(grep -F "PINNED_VERSION=$PINNED_VERSION" "$SCRIPT")" "the script pins gitleaks $PINNED_VERSION"
while read -r platform name sum; do
  # The entry is keyed by uname, so name the archive by version as the script does.
  assert_nonempty "$(grep -F "$platform)" "$SCRIPT" | grep -F "${name/$PINNED_VERSION/\${PINNED_VERSION\}}" | grep -F "$sum")" \
    "the script pins $name with SHA-256 ${sum:0:12}... for $platform"
done <<< "$PINS"

# The host's archive comes from the script's own table, so the two cannot disagree.
HOST="$(uname -s)-$(uname -m)"
PIN=$(bash "$SCRIPT" --pin 2>&1)
assert_eq "$(printf '%s\n' "$PINS" | grep "^$HOST " | cut -d' ' -f2-)" "$PIN" "--pin prints the archive and SHA-256 pinned for $HOST"
HOST_ARCHIVE=${PIN%% *}
URL="https://github.com/gitleaks/gitleaks/releases/download/v$PINNED_VERSION/$HOST_ARCHIVE"
# A supported platform other than this host.
OTHER=$(printf '%s\n' "$PINS" | grep -v "^$HOST " | head -n 1)
OTHER_PLATFORM=${OTHER%% *}
OTHER_SHA256=${OTHER##* }

sha256() { if command -v sha256sum >/dev/null; then sha256sum; else shasum -a 256; fi; }

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

# uname_as <platform> — a bin dir whose uname reports <platform>, as `uname -s`-`uname -m`.
uname_as() {
  local d="$TMP/uname-$1"
  mkdir -p "$d"
  printf '#!/bin/sh\ncase "$1" in -s) echo "%s" ;; -m) echo "%s" ;; *) exit 1 ;; esac\n' "${1%%-*}" "${1#*-}" > "$d/uname"
  chmod +x "$d/uname"
  echo "$d"
}

# path_without <tool>... — a bin dir holding the tools the script needs, minus <tool>...
path_without() {
  local d="$TMP/without-$(echo "$*" | tr ' ' '-')" t p
  mkdir -p "$d"
  for t in git mktemp rm dirname uname cut tar gzip curl node sed wc tr cat sha256sum shasum; do
    case " $* " in *" $t "*) continue ;; esac
    p=$(command -v "$t") && ln -sf "$p" "$d/$t"
  done
  echo "$d"
}
BASH_BIN=$(command -v bash)

# repo <name> — a git repo with one clean commit, tagged "base".
repo() {
  local d="$TMP/$1"
  mkdir -p "$d"
  (
    cd "$d" || exit 1
    git init -q -b main .
    git config user.email t@example.com
    git config user.name t
    echo 'clean' > clean.txt
    git add clean.txt
    git commit -q -m base
    git tag base
  )
  echo "$d"
}

# run_scan <repo> <archive> <base> <head>
run_scan() { OUT=$(cd "$1" && GITLEAKS_ARCHIVE="$2" bash "$SCRIPT" "$3" "$4" 2>&1); RC=$?; }

# A checksum mismatch fails before anything in the archive runs. The fake
# archive holds a "gitleaks" that leaves a marker if it is ever executed.
T=$(repo mismatch-fake)
mkdir -p "$TMP/fake"
printf '#!/bin/sh\ntouch "%s/ran"\n' "$TMP" > "$TMP/fake/gitleaks"
chmod +x "$TMP/fake/gitleaks"
tar -czf "$TMP/fake.tar.gz" -C "$TMP/fake" gitleaks
run_scan "$T" "$TMP/fake.tar.gz" base HEAD
assert_ne "0" "$RC" "an archive with the wrong SHA-256 fails"
assert_contains "$OUT" "SHA-256 mismatch" "the failure names the checksum mismatch"
assert_eq "absent" "$([ -e "$TMP/ran" ] && echo present || echo absent)" "nothing in a mismatched archive runs"

T=$(repo missing-archive)
run_scan "$T" "$TMP/no-such-archive.tar.gz" base HEAD
assert_ne "0" "$RC" "a GITLEAKS_ARCHIVE that does not exist fails rather than downloading"
assert_contains "$OUT" "no-such-archive.tar.gz" "the missing archive is named"

# An unsupported host fails before the archive is checked, even with
# GITLEAKS_ARCHIVE set, naming the host and the supported platforms.
rm -f "$TMP/ran"
T=$(repo unsupported-host)
OUT=$(cd "$T" && PATH="$(uname_as Plan9-mips):$PATH" GITLEAKS_ARCHIVE="$TMP/fake.tar.gz" bash "$SCRIPT" base HEAD 2>&1); RC=$?
assert_ne "0" "$RC" "an unsupported host fails"
assert_contains "$OUT" "Plan9-mips" "the failure names the host"
for platform in Linux-x86_64 Darwin-arm64 Darwin-x86_64; do
  assert_contains "$OUT" "$platform" "the failure names the supported platform $platform"
done
assert_not_contains "$OUT" "SHA-256" "an unsupported host fails before any checksum"
assert_eq "absent" "$([ -e "$TMP/ran" ] && echo present || echo absent)" "nothing in the archive runs on an unsupported host"
OUT=$(PATH="$(uname_as Plan9-mips):$PATH" bash "$SCRIPT" --pin 2>&1); RC=$?
assert_ne "0" "$RC" "--pin fails on an unsupported host"
assert_contains "$OUT" "Plan9-mips" "--pin names the unsupported host"

# With no sha256sum on PATH, the checksum is computed with shasum. The shasum
# on PATH logs its arguments and runs the real one.
NOSHA=$(path_without sha256sum shasum)
printf '#!/bin/sh\necho "$*" >> "%s/shasum.log"\nexec "%s" "$@"\n' "$TMP" "$(command -v shasum)" > "$NOSHA/shasum"
chmod +x "$NOSHA/shasum"
FAKE_SHA256=$(sha256 < "$TMP/fake.tar.gz" | cut -d' ' -f1)
T=$(repo shasum-fallback)
OUT=$(cd "$T" && PATH="$NOSHA" GITLEAKS_ARCHIVE="$TMP/fake.tar.gz" "$BASH_BIN" "$SCRIPT" base HEAD 2>&1); RC=$?
assert_ne "0" "$RC" "the fake archive still fails its checksum under shasum"
assert_contains "$OUT" "got $FAKE_SHA256" "the SHA-256 is computed with shasum when sha256sum is absent"
assert_contains "$(cat "$TMP/shasum.log" 2>/dev/null)" "-a 256" "shasum was run with -a 256"

# With neither tool, the script fails before checking anything.
rm -f "$NOSHA/shasum"
T=$(repo no-checksum-tool)
OUT=$(cd "$T" && PATH="$NOSHA" GITLEAKS_ARCHIVE="$TMP/fake.tar.gz" "$BASH_BIN" "$SCRIPT" base HEAD 2>&1); RC=$?
assert_ne "0" "$RC" "a host with neither sha256sum nor shasum fails"
assert_contains "$OUT" "sha256sum" "the failure names sha256sum"
assert_contains "$OUT" "shasum" "the failure names shasum"
assert_not_contains "$OUT" "mismatch" "no checksum is compared without a tool to compute it"

# The real archive, for the scan checks.
ARCHIVE=""
SKIP_REASON=""
if [ -n "${GITLEAKS_ARCHIVE:-}" ] && [ -f "$GITLEAKS_ARCHIVE" ]; then
  ARCHIVE="$GITLEAKS_ARCHIVE"
elif curl -fsSL --max-time 60 -o "$TMP/gitleaks.tar.gz" "$URL" 2>/dev/null; then
  ARCHIVE="$TMP/gitleaks.tar.gz"
else
  SKIP_REASON="no GITLEAKS_ARCHIVE file and no network to download $HOST_ARCHIVE"
  echo "  SKIP  scan checks: $SKIP_REASON"
fi

if [ -n "$ARCHIVE" ]; then
  # A copy of the real archive with one byte changed.
  cp "$ARCHIVE" "$TMP/tampered.tar.gz"
  printf '\x00' | dd of="$TMP/tampered.tar.gz" bs=1 seek=100 count=1 conv=notrunc 2>/dev/null
  T=$(repo mismatch-real)
  run_scan "$T" "$TMP/tampered.tar.gz" base HEAD
  assert_ne "0" "$RC" "the real archive with one byte changed fails"
  assert_contains "$OUT" "SHA-256 mismatch" "the one-byte change is reported as a checksum mismatch"
  assert_not_contains "$OUT" "with gitleaks $PINNED_VERSION" "no scan starts after a mismatch"

  # An archive for another platform is a checksum mismatch, never a scan. The
  # host reports $OTHER_PLATFORM and is handed this host's genuine archive.
  T=$(repo other-platform)
  OUT=$(cd "$T" && PATH="$(uname_as "$OTHER_PLATFORM"):$PATH" GITLEAKS_ARCHIVE="$ARCHIVE" bash "$SCRIPT" base HEAD 2>&1); RC=$?
  assert_ne "0" "$RC" "$HOST_ARCHIVE on a $OTHER_PLATFORM host fails"
  assert_contains "$OUT" "SHA-256 mismatch" "an archive for another platform is reported as a checksum mismatch"
  assert_contains "$OUT" "expected $OTHER_SHA256" "the archive is checked against the $OTHER_PLATFORM checksum"
  assert_not_contains "$OUT" "with gitleaks $PINNED_VERSION" "no scan starts with an archive for another platform"

  T=$(repo clean-range)
  (cd "$T" && echo 'more clean text' > notes.txt && git add notes.txt && git commit -q -m clean)
  run_scan "$T" "$ARCHIVE" base HEAD
  assert_eq "0" "$RC" "a clean range passes"
  assert_contains "$OUT" "with gitleaks $PINNED_VERSION" "the clean range was scanned"

  # A GitHub token shape, joined at runtime from a hash so no literal is committed.
  FAKE_PAT="gh""p_$(printf 'h0-1 fixture' | sha256 | cut -c1-36)"
  T=$(repo added-then-removed)
  (
    cd "$T" || exit 1
    echo "GH=$FAKE_PAT" > config.env
    git add config.env && git commit -q -m 'add config'
    git rm -q config.env && git commit -q -m 'remove config'
  )
  LEAK_SHA=$(git -C "$T" rev-parse HEAD~1)
  assert_eq "" "$(git -C "$T" ls-files config.env)" "the head tree no longer holds the token file"
  run_scan "$T" "$ARCHIVE" base HEAD
  assert_eq "1" "$RC" "a token added and then removed in the range exits 1"
  assert_contains "$OUT" "$LEAK_SHA" "the commit that added the token is named"
  assert_contains "$OUT" "config.env" "the file is named"
  assert_contains "$OUT" "github-pat" "the rule is named"
  assert_not_contains "$OUT" "$FAKE_PAT" "the token is not printed"
  assert_not_contains "$OUT" "${FAKE_PAT#ghp_}" "no part of the token body is printed"
fi

if [ -n "$SKIP_REASON" ]; then
  printf '  --- %d checks, %d failed; scan checks skipped: %s\n' "$TESTS_RUN" "$TESTS_FAILED" "$SKIP_REASON"
  [ "$TESTS_FAILED" -eq 0 ] || exit 1
  exit 0
fi
finish

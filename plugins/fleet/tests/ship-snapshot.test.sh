#!/usr/bin/env bash
# Fixture test for bin/fleet-ship-snapshot (L0.2): the sftp batch uploads
# snapshot.json.tmp and renames it to snapshot.json (L-D6), a failed put leaves
# snapshot.json as it was, bad arguments are refused before sftp runs, and the
# sshd and authorized_keys templates restrict the key (L-D7). sftp is the stub
# in stubs/sftp, through SFTP_BIN.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

PLUGIN="$(cd .. && pwd -P)"
SHIP="$PLUGIN/bin/fleet-ship-snapshot"
STUB="$PLUGIN/tests/stubs/sftp"
assert_file "$SHIP" "fleet-ship-snapshot exists"
if [ -x "$SHIP" ]; then _pass "fleet-ship-snapshot is executable"; else _fail "fleet-ship-snapshot is executable"; fi
if [ -x "$STUB" ]; then _pass "the sftp stub is executable"; else _fail "the sftp stub is executable"; fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
SNAP="$TMP/local/snap.json"
mkdir -p "$TMP/local"
printf '{"schema":"fleet-snapshot/1","host":"lab","at":"2026-12-16T00:00:00Z"}\n' > "$SNAP"

# ship <case> [args...] — runs the script against a fresh stub root and log.
# Sets RC, OUT (stdout), ERR (stderr), LOGD and ROOTD.
ship() {
  local name="$1"; shift
  LOGD="$TMP/$name/log"; ROOTD="$TMP/$name/root"
  mkdir -p "$ROOTD"
  SFTP_BIN="$STUB" SFTP_STUB_LOG="$LOGD" SFTP_STUB_ROOT="$ROOTD" \
    sh "$SHIP" "$@" > "$TMP/$name.out" 2> "$TMP/$name.err"
  RC=$?
  OUT="$(cat "$TMP/$name.out")"; ERR="$(cat "$TMP/$name.err")"
}

# --- the batch, and the file it leaves -----------------------------------------
ship plain --file "$SNAP" --dest fleet-drop@ui-host
assert_eq "0" "$RC" "a valid snapshot ships: exit 0"
assert_eq "put $SNAP snapshot.json.tmp
rename snapshot.json.tmp snapshot.json" "$(cat "$LOGD/batch")" "the batch is put to snapshot.json.tmp, then rename to snapshot.json"
assert_eq "$(cat "$SNAP")" "$(cat "$ROOTD/snapshot.json" 2>/dev/null)" "snapshot.json at the destination equals the input"
assert_eq "no" "$([ -e "$ROOTD/snapshot.json.tmp" ] && echo yes || echo no)" "no snapshot.json.tmp is left behind"
ARGV="$(cat "$LOGD/argv")"
assert_eq "-b
-
-o
BatchMode=yes
--
fleet-drop@ui-host" "$ARGV" "sftp runs as sftp -b - -o BatchMode=yes -- <dest>"

mkdir -p "$TMP/dir/root/drop"
ship dir --file "$SNAP" --dest fleet-drop@ui-host --dir drop
assert_eq "0" "$RC" "with --dir: exit 0"
assert_eq "cd drop
put $SNAP snapshot.json.tmp
rename snapshot.json.tmp snapshot.json" "$(cat "$LOGD/batch")" "with --dir the batch starts with cd <dir>"
assert_eq "$(cat "$SNAP")" "$(cat "$ROOTD/drop/snapshot.json" 2>/dev/null)" "with --dir snapshot.json lands in that directory"

ship opts --file "$SNAP" --dest fleet-drop@ui-host --identity "$TMP/id_ed25519" --port 2222
assert_eq "0" "$RC" "with --identity and --port: exit 0"
assert_eq "-b
-
-o
BatchMode=yes
-i
$TMP/id_ed25519
-P
2222
--
fleet-drop@ui-host" "$(cat "$LOGD/argv")" "--identity and --port pass to sftp as -i and -P"

# --- a replaced snapshot -------------------------------------------------------
ship replace --file "$SNAP" --dest fleet-drop@ui-host
printf '{"schema":"fleet-snapshot/1","host":"lab","at":"2026-12-16T00:05:00Z"}\n' > "$TMP/local/next.json"
SFTP_BIN="$STUB" SFTP_STUB_LOG="$LOGD" SFTP_STUB_ROOT="$ROOTD" sh "$SHIP" --file "$TMP/local/next.json" --dest fleet-drop@ui-host
assert_eq "0" "$?" "a second upload over an existing snapshot.json: exit 0"
assert_eq "$(cat "$TMP/local/next.json")" "$(cat "$ROOTD/snapshot.json")" "the second upload replaces snapshot.json"

# --- a failed put ---------------------------------------------------------------
mkdir -p "$TMP/failput/root"
printf '{"old":true}\n' > "$TMP/failput/root/snapshot.json"
SFTP_STUB_FAIL=put ship failput --file "$SNAP" --dest fleet-drop@ui-host
assert_eq "1" "$RC" "a failed put: exit 1"
assert_contains "$ERR" "sftp stub: put $SNAP: Permission denied" "a failed put: stderr carries sftp's stderr"
assert_eq '{"old":true}' "$(cat "$ROOTD/snapshot.json")" "a failed put leaves snapshot.json unchanged"
assert_eq "no" "$([ -e "$ROOTD/snapshot.json.tmp" ] && echo yes || echo no)" "a failed put leaves no snapshot.json.tmp"

SFTP_STUB_FAIL=rename ship failrename --file "$SNAP" --dest fleet-drop@ui-host
assert_eq "1" "$RC" "a failed rename: exit 1"
assert_contains "$ERR" "sftp stub: rename" "a failed rename: stderr carries sftp's stderr"
assert_eq "no" "$([ -e "$ROOTD/snapshot.json" ] && echo yes || echo no)" "a failed rename leaves no snapshot.json"

ship faildir --file "$SNAP" --dest fleet-drop@ui-host --dir missing
assert_eq "1" "$RC" "a --dir the server lacks: exit 1"
assert_contains "$ERR" "No such file or directory" "a --dir the server lacks: stderr carries sftp's stderr"

# --- refusals: exit 64, sftp not called -------------------------------------------
printf '{"schema": "fleet-snapshot/1", "host":' > "$TMP/local/partial.json"
printf 'not json\n' > "$TMP/local/text.json"
refused() {
  local name="$1" label="$2"; shift 2
  ship "$name" "$@"
  assert_eq "64" "$RC" "$label: exit 64"
  assert_eq "no" "$([ -e "$LOGD/argv" ] && echo yes || echo no)" "$label: sftp is not called"
  assert_nonempty "$ERR" "$label: a reason on stderr"
}
refused nofile "missing --file" --dest fleet-drop@ui-host
refused nodest "missing --dest" --file "$SNAP"
refused partial "a truncated JSON file" --file "$TMP/local/partial.json" --dest fleet-drop@ui-host
refused text "a file that is not JSON" --file "$TMP/local/text.json" --dest fleet-drop@ui-host
refused absent "a file that does not exist" --file "$TMP/local/nope.json" --dest fleet-drop@ui-host
refused novalue "--file with no value" --dest fleet-drop@ui-host --file
refused unknown "an unknown option" --file "$SNAP" --dest fleet-drop@ui-host --force
refused dashdest "a --dest that starts with -" --file "$SNAP" --dest -oProxyCommand=x
refused port "a --port that is not a number" --file "$SNAP" --dest fleet-drop@ui-host --port 22x
refused quote "a --file path with a quote" --file "$TMP/local/a\"b.json" --dest fleet-drop@ui-host
cp "$SNAP" "$TMP/local/sp ace.json"
refused space "a --file path with a space, which the sftp batch would split" --file "$TMP/local/sp ace.json" --dest fleet-drop@ui-host
refused baddir "a --dir with a space" --file "$SNAP" --dest fleet-drop@ui-host --dir "a b"

OUT="$(sh "$SHIP" --help 2>&1)"; RC=$?
assert_eq "0" "$RC" "--help: exit 0"
assert_contains "$OUT" "fleet-ship-snapshot --file <snapshot> --dest <user@host>" "--help prints the usage line"

# --- templates ------------------------------------------------------------------
CONF="$(cat "$PLUGIN/drop/sshd-fleet-drop.conf" 2>/dev/null)"
assert_contains "$CONF" "Match User " "sshd-fleet-drop.conf is a Match User block"
assert_contains "$CONF" "ForceCommand internal-sftp -m 0640" "sshd-fleet-drop.conf forces internal-sftp -m 0640"
assert_contains "$CONF" "ChrootDirectory " "sshd-fleet-drop.conf sets ChrootDirectory"
assert_contains "$CONF" "AllowTcpForwarding no" "sshd-fleet-drop.conf sets AllowTcpForwarding no"
assert_contains "$CONF" "X11Forwarding no" "sshd-fleet-drop.conf sets X11Forwarding no"
assert_contains "$CONF" "PermitTTY no" "sshd-fleet-drop.conf sets PermitTTY no"
KEYS="$(grep -v '^#' "$PLUGIN/drop/authorized_keys.example" 2>/dev/null)"
assert_contains "$KEYS" "restrict " "authorized_keys.example carries the restrict option on its key line"
SVC="$(cat "$PLUGIN/drop/fleet-ship.service" 2>/dev/null)"
assert_contains "$SVC" "export" "fleet-ship.service runs fleet export"
assert_contains "$SVC" "--out " "fleet-ship.service exports with --out"
assert_contains "$SVC" "fleet-ship-snapshot --file " "fleet-ship.service runs fleet-ship-snapshot"
TIMER="$(cat "$PLUGIN/drop/fleet-ship.timer" 2>/dev/null)"
assert_contains "$TIMER" "OnUnitActiveSec=5min" "fleet-ship.timer fires every 5 minutes"

# --- docs ----------------------------------------------------------------------
DOC="$(cat "$PLUGIN/DROP.md" 2>/dev/null)"
for name in "fleet export" "fleet-ship-snapshot" "fleet ui --drop" "FLEET_DROP_STALE_MINUTES" "--dry-run"; do
  assert_contains "$DOC" "$name" "DROP.md names $name"
done
assert_contains "$(cat "$PLUGIN/README.md")" "(DROP.md)" "README.md links DROP.md"

finish

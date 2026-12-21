#!/usr/bin/env bash
# Shows that the TV0 gate (../../gate-tv0.test.sh) fails when a Phase 0 package is
# reverted (#467). Run by hand; scripts/test.sh does not run it.
#
#   bash plugins/fleet/tests/fixtures/tv0/revert-proof.sh [T0.1 ... T0.5]
#
# For each package (default: all five) it clones the committed HEAD into a temp
# directory, makes the branch scratch/revert-<package>, commits the reverse of
# the package's merge there, and runs the gate in that clone. "control" is the
# same with nothing reverted, and must pass. The runs go in parallel. This
# checkout is only read, and nothing is pushed.
#
# Only what the package shipped is reverted: its source, not its docs or its own
# tests. T0.2 shipped test infrastructure, so for it that is the stub and
# scripts/test.sh. Exits 0 when the control passes and every revert fails.
set -uo pipefail
ROOT=$(git -C "$(dirname "$0")" rev-parse --show-toplevel) || exit 1
SCRIPTS=plugins/agentic-work-packages/skills/agentic-work-packages/assets/scripts
WORK=$(mktemp -d) || exit 1
trap 'rm -rf "$WORK"' EXIT

merge_of() {
  case "$1" in
    T0.1) echo d123bb8 ;; T0.2) echo b779d26 ;; T0.3) echo 16095e2 ;;
    T0.4) echo 735c4ac ;; T0.5) echo 5a1644a ;;
    *) return 1 ;;
  esac
}

prove() { # <package|control>
  local p=$1 dir="$WORK/$1" m paths
  git clone -q --shared "$ROOT" "$dir" || return 70
  cd "$dir" || return 70
  git checkout -q -b "scratch/revert-$p" || return 70
  if [ "$p" != control ]; then
    m=$(merge_of "$p")
    paths=(plugins/fleet/src plugins/fleet/bin "$SCRIPTS")
    [ "$p" = T0.2 ] && paths=(plugins/fleet/tests/stubs scripts/test.sh)
    git diff --binary "$m^1" "$m" -- "${paths[@]}" | git apply -R --index || return 70
    git -c user.name=scratch -c user.email=scratch@example.invalid commit -q -m "scratch: revert $p" || return 70
  fi
  env -u TMUX_TMPDIR -u FLEET_TEST_PIDDIR bash plugins/fleet/tests/gate-tv0.test.sh > "$WORK/$p.out" 2>&1
}

want=("$@"); [ ${#want[@]} -gt 0 ] || want=(T0.1 T0.2 T0.3 T0.4 T0.5)
for p in "${want[@]}"; do merge_of "$p" > /dev/null || { echo "revert-proof: unknown package $p" >&2; exit 64; }; done

for p in control "${want[@]}"; do
  ( prove "$p" 2> "$WORK/$p.err"; echo $? > "$WORK/$p.rc" ) &
done
wait

status=0
for p in control "${want[@]}"; do
  rc=$(cat "$WORK/$p.rc")
  tally=$(command grep -E -- '--- [0-9]+ checks' "$WORK/$p.out" 2> /dev/null | tail -n 1 | sed 's/^ *//')
  if [ "$rc" = 70 ] || [ -z "$tally" ]; then
    echo "ERROR $p: the gate did not run to its tally (exit $rc)"; cat "$WORK/$p.err"; status=1
  elif [ "$p" = control ]; then
    if [ "$rc" = 0 ]; then echo "PASS  control: the gate passes with nothing reverted  $tally"; else
      echo "FAIL  control: the gate fails with nothing reverted  $tally"; command grep -A1 '^  FAIL' "$WORK/$p.out"; status=1; fi
  elif [ "$rc" = 0 ]; then
    echo "FAIL  $p reverted: the gate still passes  $tally"; status=1
  else
    echo "PASS  $p reverted: the gate fails  $tally"
    command grep '^  FAIL' "$WORK/$p.out" | head -n 12
  fi
done
exit $status

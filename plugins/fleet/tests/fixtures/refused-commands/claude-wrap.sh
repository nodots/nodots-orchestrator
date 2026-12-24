#!/usr/bin/env bash
# claude-wrap.sh <claude args...>: the claude stub (tests/stubs/claude.sh), then,
# when it left a BLOCKER.md the branch does not carry, that file committed and
# pushed, as a worker that parks commits its blocker. Exits with the stub's code.
set -u
STUBS="$(cd "$(dirname "$0")/../../stubs" && pwd -P)"
bash "$STUBS/claude.sh" "$@"
rc=$?
if [ -f BLOCKER.md ] && ! git ls-files --error-unmatch BLOCKER.md > /dev/null 2>&1; then
  git add BLOCKER.md \
    && git -c user.name=stub -c user.email=stub@example.invalid commit -q -m "${FLEET_PACKAGE:-stub}: blocker" -- BLOCKER.md \
    && git push -q origin HEAD || exit 9
fi
exit "$rc"

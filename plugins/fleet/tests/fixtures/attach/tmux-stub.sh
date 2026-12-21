#!/usr/bin/env bash
# Recording tmux stub for attach.test.sh (TMUX_BIN). Appends one line per call,
# its arguments joined by spaces, to $ATTACH_TMUX_REC, and exits
# ${ATTACH_TMUX_EXIT:-0}. An empty record file means tmux never ran.
printf '%s\n' "$*" >> "${ATTACH_TMUX_REC:?ATTACH_TMUX_REC is not set}"
exit "${ATTACH_TMUX_EXIT:-0}"

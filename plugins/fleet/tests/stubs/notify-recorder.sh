#!/usr/bin/env bash
# A recording stub for notify.test.sh, copied in as `curl` and as `notifier`;
# the name it runs under says which it is.
#
# Every call appends one line to $NOTIFY_RECORDER_DIR/calls.jsonl:
#   {"name": "<curl|notifier>", "argv": [...], "stdin": "<what it read>"}
#
# curl:     then runs the real curl ($NOTIFY_RECORDER_CURL) with the same argv
#           and the same stdin, and exits with its status.
# notifier: exits 1 while $NOTIFY_RECORDER_DIR/notifier.fail exists, else 0.
set -u
name=$(basename "$0")
dir=${NOTIFY_RECORDER_DIR:?NOTIFY_RECORDER_DIR is not set}
in=$(mktemp "$dir/stdin.XXXXXX")
trap 'rm -f "$in"' EXIT
cat > "$in"
node -e '
  const fs = require("fs");
  const [log, name, inFile, ...argv] = process.argv.slice(1);
  fs.appendFileSync(log, JSON.stringify({ name, argv, stdin: fs.readFileSync(inFile, "utf8") }) + "\n");
' "$dir/calls.jsonl" "$name" "$in" "$@" || exit 70

case "$name" in
  curl)
    "${NOTIFY_RECORDER_CURL:?NOTIFY_RECORDER_CURL is not set}" "$@" < "$in"
    exit $?
    ;;
  *)
    if [ -f "$dir/notifier.fail" ]; then echo "notifier stub: told to fail" >&2; exit 1; fi
    exit 0
    ;;
esac

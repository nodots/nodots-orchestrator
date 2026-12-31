# refused-commands fixtures

`setup.sh` builds the fixture fleet of `tests/refused-commands.test.sh` (F0.9)
at test time, outside the tree. `claude-wrap.sh` runs the claude stub and then
commits and pushes the `BLOCKER.md` it wrote, as a parking worker does, so that
an unpark has a tracked file to remove.

With `CLAUDE_STUB_BLOCKER_<PACKAGE>` set to a file of this directory,
`claude-wrap.sh` writes that file as the `BLOCKER.md` in place of the stub's.
`ask.md` is one with an open ask and `Class: lane-test`: a block that a refused
command is not about (A0.5b, #606).

`ten-commands.txt` is **not** a recording. It is ten refused commands, one per
line, the first a `sed -i`, written for A0.5b: the item that showed the fault
on 2026-12-31 held ten commands, and the session that fixed it could not read
that fleet's state. `ui/test/fixtures/unblock-items-refused.json` is what
`fleet unblock list --json` gives for them, and section G of
`tests/refused-commands.test.sh` checks the file against the list.

`derived-denial.ndjson` is **not** a recording. It is the real `result` line
from `../worker-tty/real-2.1.353.ndjson` (claude 2.1.353, line 23) with one
entry put into its empty `permission_denials` array, in the documented shape
`{ tool_name, tool_use_id, tool_input }`.

The F0.8 worker session could not run `claude` (its own permission rules
refused it), so no real refusal was recorded. Replace this file with
`real-denial.ndjson`, recorded from a real run, for example:

```
claude -p 'Run exactly: gh pr list --json x' --output-format json \
  --permission-mode default --permission-prompts none > real-denial.ndjson
```

and point `tests/refused-read.test.sh` and the stub at it.

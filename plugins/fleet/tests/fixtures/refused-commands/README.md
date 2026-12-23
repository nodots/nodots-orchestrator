# refused-commands fixtures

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

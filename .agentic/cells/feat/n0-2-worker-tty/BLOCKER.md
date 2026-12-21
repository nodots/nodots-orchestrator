# BLOCKER: N0.2 — the worker session cannot run the real `claude` CLI, so the N-D7 fixture cannot be recorded

**Bucket:** on a missing capability
**Kind:** human-decision
**Reference:** #447 (scope of work, first bullet), #445 N-D7
**Owner:** the coordinator (repo owner)
**Un-blocks when:** `plugins/fleet/tests/fixtures/worker-tty/real-<version>.ndjson` is committed on `feat/n0-2-worker-tty`, with the N-D7 (a) to (f) answers, or a worker session is allowed to run `claude`

## What was needed, and why

#447 says that before any code, the worker runs the real CLI
(`claude -p --input-format stream-json --output-format stream-json --verbose`),
sends a short prompt and a second message mid-turn, saves the output to
`plugins/fleet/tests/fixtures/worker-tty/real-*.ndjson` with the CLI version in
the name, and answers N-D7 (a) to (f). N-D7 also says the relay's readable lines
and the stub's events must come from the recorded event shapes, and that the
package stops if (b) fails or (e) is true. Every later step depends on that
fixture.

This session has no approval surface. `claude --version` and `claude --help`
were denied automatically ("requires approval, and this session has no approval
surface"), and the harness said every later call that needs approval will be
denied the same way. No `claude` command can run here, so the fixture cannot be
recorded.

## Alternatives searched

- Use a fixture already in the repo: `grep -rln stream-json .` finds nothing. No
  recorded stream-json output exists.
- Write the event shapes from memory of the CLI: this breaks N-D7 ("verified
  against the real CLI, not assumed"). The stub would then confirm the
  assumption. It cannot check it. It also leaves (b) and (e), the two stop
  conditions, unanswered.
- Use the session transcripts under `~/.claude/projects/`: these are the
  interactive transcript format, not `-p` stream-json stdout, and they are
  outside the worktree. They answer none of (a) to (f).
- Use a shell redirect or another tool to start `claude`: the same denial
  applies, and routing around it is what the worker contract §1 forbids.
- Widen the session's permissions myself: that is an edit to settings outside the
  lane, and the coordinator decides it.

## The ask

N0.2-probe: How does the fixture get recorded? Options:
(1) the owner runs the probe below in this worktree and commits the files on
`feat/n0-2-worker-tty`, then re-dispatches;
(2) the coordinator adds an allow rule for the probe (for example
`Bash(claude -p --input-format stream-json:*)` and `Bash(claude --version)`)
to the worker settings and re-dispatches.
: recommend (1), because it is one run, it spends real budget once, and it does
not widen what every worker may do
: decide-by the next coordinator cycle
: cost-of-waiting N0.2 stops, and N0.3 (#448) waits on N0.2 for the relay and stub, so wave 2 also stops

Probe for option (1), run from the worktree root with `CLAUDECODE` unset:

```bash
unset CLAUDECODE
V=$(claude --version | awk '{print $1}')
D=plugins/fleet/tests/fixtures/worker-tty
mkdir -p "$D"
msg() { node -e 'process.stdout.write(JSON.stringify({type:"user",message:{role:"user",content:[{type:"text",text:process.argv[1]}]}})+"\n")' "$1"; }

# (b), (c), (f): the first message runs a tool and takes a few seconds; the
# second is written mid-turn; stdin then reaches EOF while the second message is queued.
{ msg 'Run the shell command `sleep 5; echo first` with Bash, then reply with the word one.'
  sleep 2
  msg 'Reply with the word two.'
} | claude -p --input-format stream-json --output-format stream-json --verbose \
    --permission-mode acceptEdits --permission-prompts none --allowedTools Bash \
    --max-budget-usd 0.50 --model haiku \
    > "$D/real-$V.ndjson" 2> "$D/real-$V.stderr"; echo "exit=$?" >> "$D/real-$V.stderr"

# (a): stream-json input without --verbose, and with --output-format json
msg 'Reply with ok.' | claude -p --input-format stream-json --output-format stream-json \
    --max-budget-usd 0.10 --model haiku > "$D/real-$V-no-verbose.ndjson" 2>&1; echo "exit=$?" >> "$D/real-$V-no-verbose.ndjson"
msg 'Reply with ok.' | claude -p --input-format stream-json --output-format json \
    --max-budget-usd 0.10 --model haiku > "$D/real-$V-json-out.ndjson" 2>&1; echo "exit=$?" >> "$D/real-$V-json-out.ndjson"
```

(d) is read from `total_cost_usd` on the two `result` events in
`real-$V.ndjson`. (e) is read from any event in it that is not `system`,
`assistant`, `user` or `result`, or any `control_request`.

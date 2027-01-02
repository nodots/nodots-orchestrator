#!/usr/bin/env bash
# claude stub for the fleet fixture tests. Records how it was invoked, then
# behaves per CLAUDE_STUB_MODE_<PACKAGE> (package id with . -> _):
#   pr       commit a file in lane, push, register a PR in the gh stub, exit 0.
#            The title follows the prompt: "[VERIFY]:" when the prompt asks for
#            it, "[READY]:" otherwise.
#   pr-update  a second attempt on a package that has a PR: once the file
#            CLAUDE_STUB_GATE exists (when set; up to 60 s), commit new content
#            on the branch, push, and set that PR's headRefOid in the gh stub
#   silent   print a result and exit 0 with nothing to show
#   fail     exit 3
#   auth     print the result of a logged-out CLI, exit 1
#   blocker  write BLOCKER.md with a known Kind, exit 0
#   sleep    stay alive for CLAUDE_STUB_SLEEP seconds (default 20)
# CLAUDE_STUB_DENY_<PACKAGE> adds refused commands to the result (see result()).
# CLAUDE_STUB_DELAY (seconds, default 0) sleeps before the argv file is written,
# so a suite that reads it without waiting fails on any host, not only a slow one.
set -u
PKG="${FLEET_PACKAGE:-unknown}"
KEY="CLAUDE_STUB_MODE_${PKG//./_}"
MODE="${!KEY:-silent}"
LOG="${CLAUDE_STUB_LOG:?}"
mkdir -p "$LOG"
sleep "${CLAUDE_STUB_DELAY:-0}"
n=1; while [ -e "$LOG/$PKG.$n.argv" ]; do n=$((n + 1)); done
printf '%s\n' "$@" > "$LOG/$PKG.$n.argv"
{ echo "cwd=$PWD"; echo "CLAUDECODE=${CLAUDECODE-<unset>}"; echo "FLEET_WORKER_ID=${FLEET_WORKER_ID-}"; echo "FLEET_ISSUE=${FLEET_ISSUE-}"; echo "FLEET_PACKAGE=$PKG"; echo "mode=$MODE"; } > "$LOG/$PKG.$n.env"

FORMAT=json; prev=
for a in "$@"; do [ "$prev" = --output-format ] && FORMAT=$a; prev=$a; done
DKEY="CLAUDE_STUB_DENY_${PKG//./_}"
DENY="${!DKEY:-}"

# CLAUDE_STUB_DENY_<PACKAGE>: Bash commands, one per line, that were refused.
# Each goes into the result's permission_denials ({ tool_name, tool_use_id,
# tool_input }, the shape of fixtures/refused-commands/derived-denial.ndjson).
# Under --output-format stream-json each refusal is first streamed as the
# tool_use and its error tool_result, one event per line, as the CLI does.
result() {
  if [ -z "$DENY" ]; then
    printf '{"type":"result","is_error":false,"result":"%s","session_id":"stub","total_cost_usd":0.01}\n' "$1"
    return
  fi
  node -e '
    const [text, format, deny] = process.argv.slice(1);
    const denials = deny.split("\n").filter(Boolean).map((command, i) => ({ tool_name: "Bash", tool_use_id: "toolu_stub" + i, tool_input: { command } }));
    if (format === "stream-json") for (const d of denials) {
      console.log(JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: d.tool_use_id, name: d.tool_name, input: d.tool_input }] }, session_id: "stub" }));
      console.log(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: d.tool_use_id, content: "Claude requested permissions to use Bash, but you have not granted it yet.", is_error: true }] }, session_id: "stub" }));
    }
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text, session_id: "stub", total_cost_usd: 0.01, permission_denials: denials }));' "$1" "$FORMAT" "$DENY"
}

case "$MODE" in
  pr)
    mkdir -p src && printf 'work for %s\n' "$PKG" > "src/$PKG.txt"
    git add src && git -c user.name=stub -c user.email=stub@example.invalid commit -q -m "$PKG: implement" && git push -q origin HEAD || exit 9
    branch=$(git rev-parse --abbrev-ref HEAD); sha=$(git rev-parse HEAD)
    prefix='[READY]:'; case "$*" in *'title starting "[VERIFY]:'*) prefix='[VERIFY]:' ;; esac
    node -e '
      const fs=require("fs"),p=process.env.GH_STUB_DIR+"/prs.json";
      const prs=JSON.parse(fs.readFileSync(p,"utf8"));
      const n=200+prs.length;
      prs.push({number:n,title:process.argv[4]+" "+process.argv[1]+" done",body:"Closes #"+process.env.FLEET_ISSUE,state:"OPEN",headRefName:process.argv[2],headRefOid:process.argv[3],isDraft:false,url:"https://example.invalid/pr/"+n,repo:process.env.CLAUDE_STUB_TARGET});
      fs.writeFileSync(p,JSON.stringify(prs,null,2));' "$PKG" "$branch" "$sha" "$prefix"
    result "opened PR"; exit 0 ;;
  pr-update)
    if [ -n "${CLAUDE_STUB_GATE:-}" ]; then i=0; until [ -e "$CLAUDE_STUB_GATE" ] || [ $i -ge 120 ]; do sleep 0.5; i=$((i + 1)); done; fi
    mkdir -p src && printf 'attempt %s for %s\n' "$n" "$PKG" >> "src/$PKG.txt"
    git add src && git -c user.name=stub -c user.email=stub@example.invalid commit -q -m "$PKG: attempt $n" && git push -q origin HEAD || exit 9
    branch=$(git rev-parse --abbrev-ref HEAD); sha=$(git rev-parse HEAD)
    node -e '
      const fs=require("fs"),p=process.env.GH_STUB_DIR+"/prs.json";
      const prs=JSON.parse(fs.readFileSync(p,"utf8"));
      const pr=prs.find(x=>x.headRefName===process.argv[1]&&x.state==="OPEN");
      if(!pr){process.stderr.write("claude stub: no open PR on "+process.argv[1]+"\n");process.exit(9);}
      pr.headRefOid=process.argv[2];
      fs.writeFileSync(p,JSON.stringify(prs,null,2));' "$branch" "$sha" || exit 9
    result "updated PR"; exit 0 ;;
  silent) result "did nothing"; exit 0 ;;
  fail) echo "boom" >&2; exit 3 ;;
  auth)    # the result of a CLI that is logged out (#165)
    echo '{"type":"result","subtype":"success","is_error":true,"terminal_reason":"api_error","api_error_status":null,"num_turns":1,"total_cost_usd":0,"result":"Failed to authenticate: OAuth session expired and could not be refreshed"}'
    exit 1 ;;
  blocker)
    printf '# Blocker: %s\n\n- **Bucket:** scope\n- **Kind:** `human-decision`\n- **Reference:** #%s\n- **One-line ask:** widen the lane or split the package\n' "$PKG" "${FLEET_ISSUE-}" > BLOCKER.md
    result "blocked"; exit 0 ;;
  sleep) sleep "${CLAUDE_STUB_SLEEP:-20}"; result "slept"; exit 0 ;;
  *) echo "claude stub: unknown mode $MODE" >&2; exit 2 ;;
esac

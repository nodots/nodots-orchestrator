#!/usr/bin/env bash
# gh-wrap.sh <gh.js> <gh args...>: the gh stub (tests/stubs/gh.js), after doing
# what GitHub does on a push: each open PR in GH_STUB_DIR/prs.json gets the
# head its branch has on the remote GH_STUB_REMOTE. The stub itself is not
# changed for the FV0 gate.
set -u
STUB=$1; shift
node -e '
  const fs = require("fs"), { execFileSync } = require("child_process");
  const [f, remote] = process.argv.slice(1);
  let prs; try { prs = JSON.parse(fs.readFileSync(f, "utf8")); } catch { process.exit(0); }
  let moved = false;
  for (const p of prs) {
    if (String(p.state).toUpperCase() !== "OPEN") continue;
    let head; try { head = execFileSync("git", ["--git-dir", remote, "rev-parse", "--verify", "-q", `refs/heads/${p.headRefName}`], { encoding: "utf8" }).trim(); } catch { continue; }
    if (head && head !== p.headRefOid) { p.headRefOid = head; moved = true; }
  }
  if (moved) { fs.writeFileSync(f + ".tmp", JSON.stringify(prs, null, 2)); fs.renameSync(f + ".tmp", f); }
' "$GH_STUB_DIR/prs.json" "$GH_STUB_REMOTE" || exit 1
exec node "$STUB" "$@"

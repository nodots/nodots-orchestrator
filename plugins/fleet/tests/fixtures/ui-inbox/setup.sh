#!/usr/bin/env bash
# The inbox fixture (J0.10), set up at test time:  bash setup.sh <dest>
#
# <dest> must be empty or absent and outside the repo; nothing is written into
# the tree. Two local fleets, each the unblock fixture fleet
# (../ui-unblock/setup.sh: a parked ask on #4, escalation-cap on #5, #6 held),
# each with a gh of its own, so one UI process reads both and one can fail
# alone:
#
#   <dest>/a/alpha.config.json   fleet "alpha"
#     journal: parked:4 raised 2026-12-10, cleared, raised again 2026-12-17T09:05;
#              alarm:escalation-cap#5 raised 2026-12-18T08:00:01
#   <dest>/b/bravo.config.json   fleet "bravo"
#     latched since 2026-12-19T10:00; #5 is a gate (gate-verify);
#     journal: alarm:escalation-cap#5 raised 2026-12-20T07:00, nothing for parked:4
#
#   <dest>/<x>/bin/gh-fleet   the config's bins.gh: tests/stubs/gh.js on
#                             <dest>/<x>/gh and <dest>/<x>/remote.git. While
#                             <dest>/<x>/gh/down exists it fails every call.
#
# Run fleet with GH_BIN unset: GH_BIN goes before bins.gh (src/config.js).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
STUBS="$(cd "$HERE/../../stubs" && pwd -P)"
SRC="$(cd "$HERE/../../../src" && pwd -P)"
DEST=${1:?usage: setup.sh <dest>}
mkdir -p "$DEST"
DEST="$(cd "$DEST" && pwd -P)"
if [ -n "$(ls -A "$DEST")" ]; then echo "setup.sh: $DEST is not empty" >&2; exit 64; fi

# one <dir> <config name>
one() {
  local d="$DEST/$1"
  bash "$HERE/../ui-unblock/setup.sh" "$d" > /dev/null
  cat > "$d/bin/gh-fleet" <<SH
#!/bin/sh
if [ -e "$d/gh/down" ]; then echo "gh: the tracker is down (fixture)" >&2; exit 1; fi
GH_STUB_DIR="$d/gh" GH_STUB_REMOTE="$d/remote.git" exec node "$STUBS/gh.js" "\$@"
SH
  chmod 755 "$d/bin/gh-fleet"
  node - "$d" "$2" <<'JS'
const fs = require('fs');
const [d, name] = process.argv.slice(2);
const c = JSON.parse(fs.readFileSync(`${d}/fleet.config.json`, 'utf8'));
c.bins = { gh: `${d}/bin/gh-fleet` };
fs.writeFileSync(`${d}/${name}.config.json`, JSON.stringify(c, null, 2));
fs.unlinkSync(`${d}/fleet.config.json`);
JS
}
one a alpha
one b bravo

node - "$SRC" "$DEST" <<'JS'
const fs = require('fs');
const [src, dest] = process.argv.slice(2);
const journal = require(`${src}/journal`);
const a = `${dest}/a/state`, b = `${dest}/b/state`;
journal.append(a, { at: '2026-12-10T09:00:00.000Z', type: 'raised', key: 'parked:4', issue: 4, package: 'N3.4', cycleId: '20261210T090000Z-0001', detail: 'N3.4 is parked' });
journal.append(a, { at: '2026-12-11T09:00:00.000Z', type: 'cleared', key: 'parked:4', issue: 4, package: 'N3.4', cycleId: '20261211T090000Z-0001' });
journal.append(a, { at: '2026-12-17T09:05:00.000Z', type: 'raised', key: 'parked:4', issue: 4, package: 'N3.4', cycleId: '20261217T090500Z-0001', detail: 'N3.4 is parked' });
journal.append(a, { at: '2026-12-18T08:00:01.000Z', type: 'raised', key: 'alarm:escalation-cap#5', issue: 5, package: 'P2.2', cycleId: '20261218T080000Z-0001', detail: 'P2.2 has been re-dispatched 2 time(s)' });
journal.append(b, { at: '2026-12-20T07:00:00.000Z', type: 'raised', key: 'alarm:escalation-cap#5', issue: 5, package: 'P2.2', cycleId: '20261220T070000Z-0001', detail: 'P2.2 has been re-dispatched 2 time(s)' });

const stateFile = `${b}/state.json`;
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
state.latched = { at: '2026-12-19T10:00:00.000Z', reason: 'no-progress streak of 3' };
fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
const issuesFile = `${dest}/b/gh/issues.json`;
const issues = JSON.parse(fs.readFileSync(issuesFile, 'utf8'));
const five = issues.find(i => i.number === 5);
const body = five.body.replace('\\"pattern\\":\\"solo\\"', '\\"pattern\\":\\"gate-verify\\"').replace('"pattern":"solo"', '"pattern":"gate-verify"');
if (body === five.body) throw new Error('setup.sh: #5 of fleet bravo was not made a gate');
five.body = body;
fs.writeFileSync(issuesFile, JSON.stringify(issues, null, 2));
JS

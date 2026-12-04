// UV1 gate: the fleet command the Config view's doctor panel runs, as
// $FLEET_UI_FLEET_BIN. It makes no tracker call and prints the doctor lines in
// expected.json, in fleet doctor's own prefixes, then exits 1 as a failing
// doctor does.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const PREFIX = { ok: 'ok   ', warn: 'WARN ', fail: 'FAIL ' };
const { doctor } = JSON.parse(readFileSync(join(__dirname, 'expected.json'), 'utf8'));
if (process.argv[2] !== 'doctor') {
  process.stderr.write(`doctor-stub: expected the doctor command, got ${JSON.stringify(process.argv.slice(2))}\n`);
  process.exit(64);
}
for (const [level, text] of doctor.lines) process.stdout.write(`${PREFIX[level]} ${text}\n`);
process.exit(1);

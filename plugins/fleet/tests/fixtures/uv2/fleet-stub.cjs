// The stub fleet command for the UV2 gate ($FLEET_UI_FLEET_BIN): appends its
// argv as one JSON line to $STUB_CALLS, then prints what the real command
// prints for it, and changes nothing else.
//   cycle [--apply] --json   a cycle report as JSON, with a cycleId
//   resume --reason <r>      a line on stdout
//   launch <n> --apply       a cycle report as JSON, <n> launched
//   stop <n> --apply ...     the summary line on stderr, as fleet stop writes it
//   doctor                   one ok line
// Anything else exits 64.
const fs = require('fs');

const argv = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_CALLS, JSON.stringify(argv) + '\n');

const CYCLE_ID = '20261201T120000Z-uv2a';
const apply = argv.includes('--apply');
const report = extra => process.stdout.write(JSON.stringify({ cycleId: CYCLE_ID, dryRun: !apply, outcome: apply ? 'movement' : 'exhaustion', alarms: [], ...extra }) + '\n');

switch (argv[0]) {
  case 'cycle': report({}); break;
  case 'resume': process.stdout.write('latch cleared; reason recorded.\n'); break;
  case 'launch': report({ launched: [{ issue: Number(argv[1]) }] }); break;
  case 'stop': process.stderr.write(`fleet stop: #${argv[1]} stopped by the UV2 stub; agent-ready removed\n`); break;
  case 'doctor': process.stdout.write('ok   config loads (UV2 stub)\n'); break;
  default: process.exit(64);
}

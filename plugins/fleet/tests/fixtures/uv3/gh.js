#!/usr/bin/env node
'use strict';
// gh for the UV3 gate: one GitHub for both fleets, set up by setup.sh in
// $UV3_ROOT. tests/stubs/gh.js and fixtures/ui/gh answer; this file routes.
//
//   acme/other (the peer's program; its own machine's fleet is in other/)
//       tests/stubs/gh.js, GH_STUB_DIR=$UV3_ROOT/other/gh, GH_STUB_REMOTE its
//       remote, as login peer-account. That stub records no author on a
//       comment; GitHub does, and every comment the stub holds was written as
//       peer-account, so a comments read with --jq asking for .user.login gets
//       login: peer-account on each row.
//   any other repo, or none (the ui fixture fleet acme/host#1)
//       fixtures/ui/gh, GH_STUB_ROOT=$UV3_ROOT/local/gh-root
//   auth token -u <account>          token-<account>
//   api user                         the peer side: peer-account
//
//   $UV3_ROOT/calls.log              one line per call: { side, argv, ghToken },
//                                    side peer or local, ghToken the GH_TOKEN the
//                                    call saw (null when unset)
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = process.env.UV3_ROOT;
if (!ROOT) { process.stderr.write('fixtures/uv3/gh: UV3_ROOT is not set\n'); process.exit(2); }
const TESTS = path.resolve(__dirname, '..', '..');
const PEER_REPOS = new Set(['acme/other']);
const PEER_LOGIN = 'peer-account';

const argv = process.argv.slice(2);

function repoOf(args) {
  const i = args.indexOf('--repo');
  if (i >= 0) return args[i + 1];
  const inline = args.find(a => a.startsWith('--repo='));
  if (inline) return inline.slice('--repo='.length);
  if (args[0] === 'api' && args[1] === 'graphql') {
    const v = k => { const f = args.find((x, j) => args[j - 1] === '-f' && x.startsWith(`${k}=`)); return f ? f.slice(k.length + 1) : null; };
    if (v('owner') !== null && v('name') !== null) return `${v('owner')}/${v('name')}`;
  }
  if (args[0] === 'api') {
    const m = /^\/?repos\/([^/]+)\/([^/?]+)/.exec(args[1] || '');
    if (m) return `${m[1]}/${m[2]}`;
  }
  return null;
}

const auth = argv[0] === 'auth' && argv[1] === 'token';
const repo = repoOf(argv);
const side = auth || (argv[0] === 'api' && argv[1] === 'user') || PEER_REPOS.has(String(repo).toLowerCase()) ? 'peer' : 'local';
fs.appendFileSync(path.join(ROOT, 'calls.log'), JSON.stringify({ side, argv, ghToken: process.env.GH_TOKEN === undefined ? null : process.env.GH_TOKEN }) + '\n');

if (auth) {
  const i = argv.indexOf('-u');
  if (i < 0 || !argv[i + 1]) { process.stderr.write('fixtures/uv3/gh: auth token needs -u <account>\n'); process.exit(1); }
  process.stdout.write(`token-${argv[i + 1]}\n`);
  process.exit(0);
}

if (side === 'local') {
  const r = spawnSync(process.execPath, [path.join(TESTS, 'fixtures', 'ui', 'gh'), ...argv], { stdio: 'inherit', env: { ...process.env, GH_STUB_ROOT: path.join(ROOT, 'local', 'gh-root') } });
  process.exit(r.status === null ? 70 : r.status);
}

const env = { ...process.env, GH_STUB_DIR: path.join(ROOT, 'other', 'gh'), GH_STUB_REMOTE: path.join(ROOT, 'other', 'remote.git'), FLEET_STUB_LOGIN: PEER_LOGIN };
const authored = argv[0] === 'api' && /\/issues\/\d+\/comments$/.test(argv[1] || '') && /\.user\.login/.test(argv[argv.indexOf('--jq') + 1] || '');
const r = spawnSync(process.execPath, [path.join(TESTS, 'stubs', 'gh.js'), ...argv], { stdio: ['inherit', authored ? 'pipe' : 'inherit', 'inherit'], env, encoding: 'utf8' });
if (r.status === null) process.exit(70);
if (authored && r.status === 0) {
  process.stdout.write(r.stdout.split('\n').filter(l => l.trim()).map(l => JSON.stringify({ ...JSON.parse(l), login: PEER_LOGIN }) + '\n').join(''));
}
process.exit(r.status);

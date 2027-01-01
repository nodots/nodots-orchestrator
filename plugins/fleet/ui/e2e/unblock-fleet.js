// The unblock fixture fleet (tests/fixtures/ui-unblock/setup.sh) served by a
// real fleet-ui, for the unblock specs. $FLEET_UI_FLEET_BIN is a recorder: it
// appends each argv to a log, then runs the real bin/fleet.js with it, except
// `cycle --apply`, which it answers with a report and does not run (a real
// cycle would launch a worker). With { latched: true } the fleet's state.json
// is latched before the server starts, as `fleet cycle` leaves it after the
// stop condition fires. With { blocker: '<file>' } the parked package's
// BLOCKER.md is tests/fixtures/blockers/<file> instead of the N3.4 one,
// committed and pushed on the branch before the server starts. With
// { merged: true } every package of the epic is merged (cell:merged, closed)
// and their PRs merged, and the newest cycle record holds no alarm: a finished fleet (UW.3).
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { build } from 'vite';
import { expect } from '@playwright/test';

const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
export const fleetDir = join(uiDir, '..');
// The parked package's branch in the fixture fleet.
export const BRANCH = 'feat/n3-4-queues-admin-names';

const RECORDER = `const fs = require('fs');
const { spawnSync } = require('child_process');
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.REC_CALLS, JSON.stringify(argv) + '\\n');
if (argv[0] === 'cycle' && argv.includes('--apply')) {
  process.stdout.write(JSON.stringify({ cycleId: '20261218T090000Z-e2e', dryRun: false, outcome: 'movement', alarms: [] }) + '\\n');
  process.exit(0);
}
const r = spawnSync(process.execPath, [process.env.REC_FLEET, ...argv], { stdio: 'inherit' });
process.exit(r.status === null ? 70 : r.status);
`;

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

export async function startUnblockFleet({ latched = null, blocker = null, merged = false } = {}) {
  const work = mkdtempSync(join(tmpdir(), 'fleet-ui-unblock-'));
  const fx = join(work, 'fx');
  const setup = spawnSync('bash', [join(fleetDir, 'tests', 'fixtures', 'ui-unblock', 'setup.sh'), fx], { encoding: 'utf8' });
  if (setup.status !== 0) throw new Error(`fixtures/ui-unblock/setup.sh exited ${setup.status}: ${setup.stderr || setup.error}`);
  if (blocker) {
    const wt = join(fx, 'worktrees', 'api-n3-4');
    const git = args => {
      const r = spawnSync('git', ['-C', wt, ...args], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} in ${wt} exited ${r.status}: ${r.stderr}`);
    };
    writeFileSync(join(wt, '.agentic', 'cells', BRANCH, 'BLOCKER.md'), readFileSync(join(fleetDir, 'tests', 'fixtures', 'blockers', blocker)));
    git(['commit', '-q', '-am', `N3.4: BLOCKER.md from ${blocker}`]);
    git(['push', '-q', 'origin', BRANCH]);
  }
  if (merged) {
    const issues = join(fx, 'gh', 'issues.json');
    writeFileSync(issues, JSON.stringify(JSON.parse(readFileSync(issues, 'utf8')).map(i => (
      i.number === 1 ? i : { ...i, state: 'CLOSED', labels: [...i.labels.filter(l => !l.startsWith('cell:')), 'cell:merged'] }
    )), null, 2));
    const prs = join(fx, 'gh', 'prs.json');
    writeFileSync(prs, JSON.stringify(JSON.parse(readFileSync(prs, 'utf8')).map(p => ({ ...p, state: 'MERGED' })), null, 2));
    const cycle = join(fx, 'state', 'cycles', '20261218T080000Z-0001.json');
    writeFileSync(cycle, JSON.stringify({ ...JSON.parse(readFileSync(cycle, 'utf8')), alarms: [] }));
  }
  if (latched) {
    const file = join(fx, 'state', 'state.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), latched }));
  }

  const outDir = join(work, 'dist');
  await build({ root: uiDir, logLevel: 'warn', build: { outDir, emptyOutDir: true } });

  const recorder = join(work, 'fleet-rec.cjs');
  writeFileSync(recorder, RECORDER);
  const callsFile = join(work, 'calls.jsonl');
  const env = {
    ...process.env,
    GH_BIN: join(fx, 'bin', 'gh'),
    GH_STUB_DIR: join(fx, 'gh'),
    GH_STUB_REMOTE: join(fx, 'remote.git'),
    FLEET_STUB_LOGIN: 'coordinator',
    FLEET_UI_DIST: outDir,
    FLEET_UI_FLEET_BIN: recorder,
    REC_FLEET: join(fleetDir, 'bin', 'fleet.js'),
    REC_CALLS: callsFile,
  };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  delete env.FLEET_CONFIG;
  const port = await freePort();
  const server = spawn(process.execPath, [join(fleetDir, 'bin', 'fleet-ui.js'), '--config', join(fx, 'fleet.config.json'), '--port', String(port)], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  server.stderr.on('data', c => { stderr += c; });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`fleet-ui printed no URL in 30 s; stderr:\n${stderr}`)), 30_000);
    createInterface({ input: server.stdout }).on('line', line => {
      if (/^http:\/\/127\.0\.0\.1:\d+\/#token=[0-9a-f]{64}$/.test(line)) { clearTimeout(timer); resolve(line); }
    });
    server.once('exit', code => { clearTimeout(timer); reject(new Error(`fleet-ui exited ${code} before printing a URL; stderr:\n${stderr}`)); });
  });

  return {
    fx,
    url,
    // The recorded runs, each its argv without the trailing --config <file>.
    calls() {
      if (!existsSync(callsFile)) return [];
      return readFileSync(callsFile, 'utf8').split('\n').filter(Boolean).map(l => {
        const argv = JSON.parse(l);
        expect(argv.slice(-2)).toEqual(['--config', join(fx, 'fleet.config.json')]);
        return argv.slice(0, -2);
      });
    },
    comments: key => (JSON.parse(readFileSync(join(fx, 'gh', 'comments.json'), 'utf8'))[key] || []).map(c => c.body),
    async stop() {
      if (server.exitCode === null) {
        const exited = new Promise(resolve => server.once('exit', resolve));
        server.kill('SIGTERM');
        await exited;
      }
      rmSync(work, { recursive: true, force: true });
    },
  };
}

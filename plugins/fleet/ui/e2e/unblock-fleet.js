// The unblock fixture fleet (tests/fixtures/ui-unblock/setup.sh) served by a
// real fleet-ui, for the unblock specs. $FLEET_UI_FLEET_BIN is a recorder: it
// appends each argv to a log, then runs the real bin/fleet.js with it, except
// `cycle --apply`, which it answers with a report and does not run (a real
// cycle would launch a worker). With { latched: true } the fleet's state.json
// is latched before the server starts, as `fleet cycle` leaves it after the
// stop condition fires.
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

export async function startUnblockFleet({ latched = null } = {}) {
  const work = mkdtempSync(join(tmpdir(), 'fleet-ui-unblock-'));
  const fx = join(work, 'fx');
  const setup = spawnSync('bash', [join(fleetDir, 'tests', 'fixtures', 'ui-unblock', 'setup.sh'), fx], { encoding: 'utf8' });
  if (setup.status !== 0) throw new Error(`fixtures/ui-unblock/setup.sh exited ${setup.status}: ${setup.stderr || setup.error}`);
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

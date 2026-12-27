// e2e server for the Playwright tests: the real fleet-ui server on the fixture
// fleet (tests/fixtures/ui/). It
//   1. runs fixtures/ui/setup.sh into a temp directory (worker a's session is
//      live for as long as this process runs),
//   2. builds the UI to a temp directory,
//   3. starts bin/fleet-ui.js on the fixture config, on the loopback port in
//      $FLEET_UI_E2E_PORT, with the fixture's gh wrapper as gh and a copy of
//      fixtures/ui/claude as CLAUDE_CONFIG_DIR (worker a's session transcript)
//      and a temp file as CLAUDE_CONFIG_FILE, where workspace trust is read
//      and written (src/trust.js), so no test reads or writes the real
//      ~/.claude.json,
// and prints the URL fleet-ui prints, session token in its fragment.
// SIGTERM or SIGINT stops fleet-ui and removes the temp directory, and with it
// the build, the fixture and the trust file.
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { build } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fleetDir = join(root, '..');
const port = Number(process.env.FLEET_UI_E2E_PORT);
if (!Number.isInteger(port) || port <= 0) {
  throw new Error(`e2e/server.js: FLEET_UI_E2E_PORT must be a port number, got ${JSON.stringify(process.env.FLEET_UI_E2E_PORT)}`);
}

const work = mkdtempSync(join(tmpdir(), 'fleet-ui-e2e-'));
const fixture = join(work, 'fx');
const outDir = join(work, 'dist');
let child = null;
const cleanup = () => rmSync(work, { recursive: true, force: true });
const stop = (code) => {
  if (child && child.exitCode === null) child.kill('SIGTERM');
  cleanup();
  process.exit(code);
};

try {
  // FLEET_E2E_SETUP: another fixture's setup script, called the same way; unset, fixtures/ui/setup.sh.
  const setupScript = process.env.FLEET_E2E_SETUP || join(fleetDir, 'tests', 'fixtures', 'ui', 'setup.sh');
  const setup = spawnSync('bash', [setupScript, fixture, String(process.pid)], { encoding: 'utf8' });
  if (setup.status !== 0) throw new Error(`e2e/server.js: ${setupScript} exited ${setup.status}: ${setup.stderr || setup.error}`);

  await build({ root, logLevel: 'warn', build: { outDir, emptyOutDir: true } });

  // The session transcripts: a copy of fixtures/ui/claude, never the host's.
  const claudeDir = join(work, 'claude');
  cpSync(join(fleetDir, 'tests', 'fixtures', 'ui', 'claude'), claudeDir, { recursive: true });

  // Workspace trust: a file of this run's own, holding no project, so every
  // target starts untrusted. Whatever CLAUDE_CONFIG_FILE this process was
  // given is not passed on. The file is in the temp directory cleanup()
  // removes, and so are the backups acceptTrust makes beside it.
  const trustFile = join(work, 'claude.json');
  writeFileSync(trustFile, '{}\n', { mode: 0o600 });

  child = spawn(process.execPath, [join(fleetDir, 'bin', 'fleet-ui.js'), '--config', join(fixture, 'fleet', 'fleet.config.json'), '--port', String(port)], {
    env: { ...process.env, GH_BIN: join(fixture, 'bin', 'gh'), GH_STUB_ROOT: join(fixture, 'gh-root'), FLEET_UI_DIST: outDir, CLAUDE_CONFIG_DIR: claudeDir, CLAUDE_CONFIG_FILE: trustFile },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  createInterface({ input: child.stdout }).on('line', (line) => console.log(line));
  child.on('exit', (code, signal) => {
    console.error(`e2e/server.js: fleet-ui exited (${signal || code})`);
    child = null;
    cleanup();
    process.exit(code || 1);
  });
  process.on('SIGTERM', () => stop(0));
  process.on('SIGINT', () => stop(0));
} catch (err) {
  console.error(err && err.stack ? err.stack : err);
  stop(1);
}

// e2e server for the Playwright smoke test: build the UI to a temp directory and
// serve it with `vite preview` on the loopback port in $FLEET_UI_E2E_PORT.
// U0.3 replaces this file with the fixture fleet server.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.FLEET_UI_E2E_PORT);
if (!Number.isInteger(port) || port <= 0) {
  throw new Error(`e2e/server.js: FLEET_UI_E2E_PORT must be a port number, got ${JSON.stringify(process.env.FLEET_UI_E2E_PORT)}`);
}

const outDir = mkdtempSync(join(tmpdir(), 'fleet-ui-e2e-'));
const cleanup = () => rmSync(outDir, { recursive: true, force: true });

try {
  await build({ root, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  const server = await preview({
    root,
    build: { outDir },
    preview: { host: '127.0.0.1', port, strictPort: true },
  });
  server.printUrls();
  const stop = () => {
    server.httpServer.close();
    cleanup();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
} catch (err) {
  cleanup();
  throw err;
}

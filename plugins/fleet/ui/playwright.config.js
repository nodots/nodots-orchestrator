import { createServer } from 'node:net';
import { defineConfig, devices } from '@playwright/test';

// Ask the OS for a free loopback port once. Playwright re-reads this file in each
// worker; the workers inherit the environment, so they all see the same port.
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

if (!process.env.FLEET_UI_E2E_PORT) {
  process.env.FLEET_UI_E2E_PORT = String(await freePort());
}
const port = Number(process.env.FLEET_UI_E2E_PORT);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.spec.js',
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: { baseURL },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // U0.3 replaces e2e/server.js with the fixture fleet server.
    command: 'node e2e/server.js',
    url: baseURL,
    env: { FLEET_UI_E2E_PORT: String(port) },
    reuseExistingServer: false,
    timeout: 120_000,
  },
});

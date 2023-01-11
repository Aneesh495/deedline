import { defineConfig, devices } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The browser suite runs against the real room server serving the built
// client. `make build` (or the acceptance runner) builds the client first.
const port = Number(process.env.E2E_PORT ?? 8790);
const dataDir = process.env.E2E_DATA_DIR ?? mkdtempSync(join(tmpdir(), 'dl-e2e-'));

export default defineConfig({
  testDir: 'e2e',
  timeout: 15 * 60_000,
  workers: 1,
  fullyParallel: false,
  reporter: [['line']],
  use: {
    // A control that never becomes actionable is a failure, not a hang.
    actionTimeout: 20_000,
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'off',
    screenshot: 'off',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 860 } }, grepInvert: /@mobile/ },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, grep: /@mobile/ },
  ],
  webServer: {
    command: `node packages/server/src/main.ts`,
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: { PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, STATIC_DIR: 'packages/client/dist', EXPERT_MODEL: 'models/L-A.model.json' },
  },
});

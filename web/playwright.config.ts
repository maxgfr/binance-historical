import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  workers: 2,
  timeout: 20000,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'line',
  use: { baseURL: 'http://localhost:4318', trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: devices['Desktop Chrome'] }],
  // The production build: it carries the Content-Security-Policy.
  webServer: {
    command: 'pnpm exec vite build && pnpm exec vite preview --port 4318',
    url: 'http://localhost:4318',
    reuseExistingServer: false,
  },
});

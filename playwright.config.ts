import { defineConfig, devices } from '@playwright/test'

// Browser tests against the production build, with Bluesky replaced by e2e/fake-bluesky.ts.
export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: 'http://localhost:4198/skydeck/',
    trace: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run build && npx vite preview --port 4198 --strictPort',
    url: 'http://localhost:4198/skydeck/',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
})

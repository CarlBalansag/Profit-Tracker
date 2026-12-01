// Playwright Test: browser checks that run against the QA fixture site
// (qa/harness.cjs). The fixture uses the real API routes with in-memory data,
// is already signed in, and never touches a real database or live services.
//
//   npm run e2e            run every check (starts the fixture site itself)
//   npm run e2e:phone      phone sizes only (375px and 320px, dark and light)
//   npm run e2e:report     open the last HTML report with screenshots
//
// E2E_PORT / E2E_HMR_PORT change the fixture's ports if another copy is running.
import { defineConfig, devices } from '@playwright/test'

const port = Number(process.env.E2E_PORT) || 4190
const hmrPort = Number(process.env.E2E_HMR_PORT) || 24690
const baseURL = `http://127.0.0.1:${port}`

// AGENTS.md "Mobile and responsive checks": 375px and 320px phones with touch
// on, in dark and light, then 768px tablet and 1280px laptop.
const phone = (width, height) => ({
  ...devices['Pixel 7'],
  viewport: { width, height },
  isMobile: true,
  hasTouch: true,
})

export default defineConfig({
  testDir: './e2e',
  // *.e2e.js so Vitest (which picks up *.test.js / *.spec.js) never runs these.
  testMatch: '**/*.e2e.js',
  outputDir: './test-results/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // One shared dev server compiles pages on first visit; a few workers is plenty.
  workers: process.env.CI ? 2 : 4,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: './playwright-report' }]],
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'phone-375-dark', use: { ...phone(375, 812), colorScheme: 'dark' } },
    { name: 'phone-375-light', use: { ...phone(375, 812), colorScheme: 'light' } },
    { name: 'phone-320-dark', use: { ...phone(320, 640), colorScheme: 'dark' } },
    { name: 'phone-320-light', use: { ...phone(320, 640), colorScheme: 'light' } },
    { name: 'tablet-768', use: { viewport: { width: 768, height: 1024 }, hasTouch: true, colorScheme: 'light' } },
    { name: 'laptop-1280', use: { viewport: { width: 1280, height: 800 }, colorScheme: 'light' } },
  ],
  webServer: {
    command: 'node ../qa/harness.cjs',
    url: baseURL,
    env: { QA_PORT: String(port), QA_HMR_PORT: String(hmrPort) },
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
})

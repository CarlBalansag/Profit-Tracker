// Builds the Playwright config for both targets:
// - the QA fixture site (qa/harness.cjs): in-memory data, never a real database;
// - the QA copy of the real database (qa/realcopy/serve.mjs): a local, scrubbed
//   copy with no keys to outside services.
// playwright.config.js and playwright.realcopy.config.js both call makeConfig.
import { defineConfig, devices } from '@playwright/test'

const port = Number(process.env.E2E_PORT) || 4190
const hmrPort = Number(process.env.E2E_HMR_PORT) || 24690

// Same ports as qa/realcopy/common.mjs.
export const REALCOPY_APP = `http://localhost:${Number(process.env.QA_COPY_APP_PORT) || 5180}`
export const REALCOPY_API = `http://localhost:${Number(process.env.QA_COPY_API_PORT) || 3100}`
export const REALCOPY_STATE = './test-results/realcopy-session.json'

// AGENTS.md "Mobile and responsive checks": 375px and 320px phones with touch
// on, in dark and light, then 768px tablet and 1280px laptop.
const phone = (width, height) => ({
  ...devices['Pixel 7'],
  viewport: { width, height },
  isMobile: true,
  hasTouch: true,
})

export function makeConfig({ realCopy = false } = {}) {
  const baseURL = realCopy ? REALCOPY_APP : `http://127.0.0.1:${port}`
  return defineConfig({
    // Paths are relative to the config file (the app folder).
    testDir: './e2e',
    // *.e2e.js so Vitest (which picks up *.test.js / *.spec.js) never runs these.
    testMatch: '**/*.e2e.js',
    outputDir: realCopy ? './test-results/e2e-real' : './test-results/e2e',
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 1 : 0,
    // One shared dev server compiles pages on first visit; a few workers is plenty.
    workers: process.env.CI ? 2 : 4,
    timeout: 45_000,
    expect: { timeout: 10_000 },
    reporter: [['list'], ['html', { open: 'never', outputFolder: realCopy ? './playwright-report-real' : './playwright-report' }]],
    globalSetup: realCopy ? './e2e/realcopy.setup.js' : undefined,
    use: {
      baseURL,
      storageState: realCopy ? REALCOPY_STATE : undefined,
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
    webServer: realCopy
      ? {
          command: 'node ../qa/realcopy/serve.mjs',
          // The API is the last to come up (the app is ready first); /auth/me
          // answers 401 before sign-in, which Playwright counts as ready.
          url: `${REALCOPY_API}/auth/me`,
          reuseExistingServer: true,
          timeout: 180_000,
          stdout: 'ignore',
          stderr: 'pipe',
        }
      : {
          command: 'node ../qa/harness.cjs',
          url: baseURL,
          env: { QA_PORT: String(port), QA_HMR_PORT: String(hmrPort) },
          reuseExistingServer: !process.env.CI,
          timeout: 120_000,
          stdout: 'ignore',
          stderr: 'pipe',
        },
  })
}

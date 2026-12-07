// Playwright testy Turno (npm run test:bots). Bezia LEN proti testovaciemu Supabase projektu
// z .env.test – lokalny server (tests/server.js) prepise produkcne URL/kluce v index.html
// a ak by tam ostal produkcny projekt, server odmietne bezat.
const { defineConfig, devices } = require('@playwright/test');

const PORT = 4190;
const iphone = { ...devices['iPhone 13'] }; delete iphone.defaultBrowserType;   // WebKit nie je nainstalovany -> Chromium s iPhone rozmermi
const android = { ...devices['Pixel 7'] };

module.exports = defineConfig({
  testDir: 'tests/pw',
  fullyParallel: true,
  workers: 10,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 12_000 },
  outputDir: 'test-results/artefakty',
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  globalSetup: require.resolve('./tests/pw/global-setup.js'),
  globalTeardown: require.resolve('./tests/pw/global-teardown.js'),
  use: {
    baseURL: `http://127.0.0.1:${PORT}/`,
    locale: 'sk-SK',
    timezoneId: 'Europe/Bratislava',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 15_000,
  },
  webServer: {
    command: 'node tests/server.js',
    url: `http://127.0.0.1:${PORT}/`,
    env: { PORT: String(PORT) },
    reuseExistingServer: false,
    timeout: 30_000,
  },
  projects: [
    // domovska stranka a rozlozenie: na kazdom zariadeni
    { name: 'pc', testMatch: /web\/.*\.spec\.js/, use: { viewport: { width: 1366, height: 860 } } },
    { name: 'iphone', testMatch: /web\/.*\.spec\.js/, use: iphone },
    { name: 'android', testMatch: /web\/.*\.spec\.js/, use: android },
    // funkcne scenare: kazdy test si sam vyberie zariadenie (majitel PC, zamestnanci mobil)
    { name: 'funkcie', testMatch: /funkcie\/.*\.spec\.js/ },
  ],
});

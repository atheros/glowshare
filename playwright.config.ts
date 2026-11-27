import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests', workers: 1,
  use: {
    browserName: 'chromium', trace: 'retain-on-failure',
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE },
  },
});

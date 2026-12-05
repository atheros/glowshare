import { defineConfig } from '@playwright/test';
import { z } from 'zod';

const env = z.object({ PLAYWRIGHT_CHROMIUM_EXECUTABLE: z.string().min(1).optional() }).parse(process.env);

export default defineConfig({
  testDir: './tests', workers: 1,
  use: {
    browserName: 'chromium', trace: 'retain-on-failure',
    launchOptions: { executablePath: env.PLAYWRIGHT_CHROMIUM_EXECUTABLE },
  },
});

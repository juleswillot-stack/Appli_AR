import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;

export default defineConfig({
  testDir: 'tests/e2e',
  globalSetup: './tests/e2e/globalSetup.ts',
  outputDir: 'test-results',
  // Une seule page à la fois : les mesures de vitesse restent comparables.
  workers: 1,
  timeout: 90_000,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${PORT}/`, locale: 'fr-FR', trace: 'off' },
  webServer: {
    command: `npx vite preview --port ${PORT} --strictPort`,
    port: PORT,
    reuseExistingServer: true,
  },
  projects: [
    {
      name: 'chromium',
      testIgnore: /webkit/,
      use: {
        browserName: 'chromium',
        viewport: { width: 393, height: 852 }, // iPhone 16, application en plein écran
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        permissions: ['camera'],
      },
    },
    {
      name: 'webkit',
      testMatch: /webkit/,
      use: { ...devices['iPhone 16'], browserName: 'webkit' },
    },
  ],
});

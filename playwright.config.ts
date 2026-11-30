import { defineConfig, devices } from '@playwright/test'

// Runs against `vite preview` of the existing build (`npm run build` first). The specs stub the
// backend (e2e/fake-backend.ts), so they never reach the real stack. E2E_PORT moves the server
// when another checkout's preview holds the default.
const PORT = Number(process.env.E2E_PORT ?? 4173)
const BASE_URL = `http://127.0.0.1:${PORT}`
const phone = { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } }

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : [['list']],
  webServer: {
    command: `npm run preview -- --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
  use: {
    baseURL: BASE_URL,
    timezoneId: 'Europe/Dublin',
    trace: 'retain-on-failure',
    // The service worker would sit in front of the fake backend's routes.
    serviceWorkers: 'block',
  },
  projects: [{ name: 'phone', use: phone }],
})

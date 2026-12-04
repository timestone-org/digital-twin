/** @fileoverview 浏览器无障碍检查的本地生产预览与三档桌面视口。 */
import { fileURLToPath } from 'node:url'

import { defineConfig } from '@playwright/test'

import { previewOrigin, previewPort } from './routes'

export default defineConfig({
  testDir: '.',
  testMatch: 'accessibility.spec.ts',
  retries: 0,
  workers: 2,
  timeout: 45_000,
  outputDir: 'results',
  reporter: [['line'], ['json', { outputFile: 'results/report.json' }]],
  use: {
    browserName: 'chromium',
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    launchOptions: {
      args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    },
  },
  projects: [
    { name: '720p', use: { viewport: { width: 1280, height: 720 } } },
    { name: '1080p', use: { viewport: { width: 1920, height: 1080 } } },
    { name: '4K UHD', use: { viewport: { width: 3840, height: 2160 } } },
  ],
  webServer: {
    command: `pnpm exec vite preview --config ../e2e/preview.config.ts --host 127.0.0.1 --port ${previewPort} --strictPort`,
    cwd: fileURLToPath(new URL('../app', import.meta.url)),
    url: `${previewOrigin}/ai/login`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
})

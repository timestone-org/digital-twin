/** @fileoverview 房间工作台的三档桌面交互验收。 */
import { defineConfig } from '@playwright/test'
import base from './playwright.config'

const preview = base.webServer

export default defineConfig({
  ...base,
  testMatch: 'hvac-studio-*.spec.ts',
  ...(preview && !Array.isArray(preview)
    ? { webServer: { ...preview, reuseExistingServer: true } }
    : {}),
})

/** @fileoverview 空调预测的三档桌面 Chromium 验收，配套隔离平台应用。 */
import { defineConfig } from '@playwright/test'
import base from './playwright.config'

export default defineConfig({
  ...base,
  testMatch: 'hvac-prediction.spec.ts',
  workers: 1,
})

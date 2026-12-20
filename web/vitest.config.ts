/** @fileoverview 前端单元测试与覆盖率阈值配置。 */
import { fileURLToPath, URL } from 'node:url'

import tailwind from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

const coverageThresholds = {
  lines: 80,
  branches: 75,
  statements: 80,
  functions: 85,
  'packages/*/src/**/*.ts': { lines: 95, branches: 90 },
}

export default defineConfig({
  plugins: [vue(), tailwind()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./app/src', import.meta.url)),
    },
  },
  css: {
    preprocessorOptions: {
      scss: { api: 'modern-compiler' },
    },
  },
  test: {
    server: {
      deps: { inline: ['@umoteam/editor'] },
    },
    environment: 'happy-dom',
    globals: false,
    testTimeout: 15_000,
    include: [
      '{app,packages}/*/tests/**/*.{test,spec}.ts',
      'app/tests/**/*.{test,spec}.ts',
    ],
    coverage: {
      provider: 'v8',
      reporter: [
        'text-summary',
        'html',
        [
          'lcov',
          { projectRoot: fileURLToPath(new URL('..', import.meta.url)) },
        ],
      ],
      reportsDirectory: './coverage',
      include: ['packages/**/src/**/*.{ts,vue}', 'app/src/**/*.{ts,vue}'],
      exclude: [
        '**/tests/**',
        '**/index.ts',
        '**/*.d.ts',
        '**/src/testing/**',
        'app/src/main.ts',
      ],
      ...(process.env.CI_VITEST_SHARD === '1'
        ? {}
        : { thresholds: coverageThresholds }),
    },
  },
})

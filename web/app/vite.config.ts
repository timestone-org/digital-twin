/** @fileoverview Vite 开发与构建配置，负责插件装配、环境校验与接口代理。 */
import { fileURLToPath, URL } from 'node:url'

import tailwind from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig, loadEnv } from 'vite'
import { parseAiEnabled } from './src/config/aiFeatures'
import { parseLiveCardLimit } from './src/config/liveCardLimit'
import { CHUNK_WARNING_LIMIT_KB, chunkBudget } from './vite-plugins/chunkBudget'
import { fontAssets } from './vite-plugins/fontAssets'
import { umoAssets } from './vite-plugins/umoAssets'

// 开发期接口与静态资源代理目标地址
const DEV_API_TARGET =
  process.env.VITE_DEV_API_TARGET ?? 'http://127.0.0.1:8080'

export default defineConfig(({ mode }) => {
  const env = loadEnv(
    mode,
    fileURLToPath(new URL('.', import.meta.url)),
    'VITE_',
  )
  if (parseAiEnabled(env.VITE_AI_ENABLED)) {
    parseLiveCardLimit(env.VITE_KNOWLEDGE_CHAT_MAX_ACTIVE_LIVE_CARDS)
  }
  return {
    base: '/ai/',
    worker: { format: 'es', plugins: () => [chunkBudget()] },
    optimizeDeps: { exclude: ['echarts', 'zrender'] },
    plugins: [vue(), tailwind(), umoAssets(), fontAssets(), chunkBudget()],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    css: {
      preprocessorOptions: {
        scss: { api: 'modern-compiler' },
      },
    },
    server: {
      port: 5173,
      proxy: {
        '/api': { target: DEV_API_TARGET, changeOrigin: true, ws: true },
        '/oss': { target: DEV_API_TARGET, changeOrigin: true },
      },
    },
    build: {
      target: 'es2022',
      sourcemap: true,
      chunkSizeWarningLimit: CHUNK_WARNING_LIMIT_KB,
    },
  }
})

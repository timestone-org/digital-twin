import { fileURLToPath, URL } from 'node:url'

import tailwind from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig, loadEnv } from 'vite'
import { parseAiEnabled } from './src/config/aiFeatures'
import { parseLiveCardLimit } from './src/config/liveCardLimit'
import { CHUNK_WARNING_LIMIT_KB, chunkBudget } from './vite-plugins/chunkBudget'
import { fontAssets } from './vite-plugins/fontAssets'
import { umoAssets } from './vite-plugins/umoAssets'

/**
 * 开发期把 /api 与 /oss 代到边缘网关；生产由 nginx 同域反代，前端不配绝对地址。
 *
 * ⚠ 默认指向边缘（compose 的 8080）而不是某个服务端口：platform-server 认的是
 * 边缘注入的签名身份头，直连它的端口一律 401；而 auth 与 platform 分属两个前缀，
 * 只有边缘知道该把哪个前缀转给谁。
 * ⚠ /oss 也必须代：素材是直传直取的同源地址（ASSET_BASE_URL），少了这条规则，
 * 开发期上传与模型加载一律落到 vite 自己身上，得到的是 index.html 而不是 404，
 * 于是错误发生在解析 GLB 的地方，看着像素材坏了。
 */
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
    // 图表注册表必须共享一个 ESM 实例，预构建的子入口可能重复加载带版本号与裸 URL 的核心。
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
        // ⚠ `ws` 不能省：少了它 vite 只代普通请求，`/api/v1/realtime/ws` 的
        // Upgrade 根本不会转给边缘——它落到 vite 自己那条只认 `vite-hmr` 的
        // 升级处理上，被静默丢掉。表现是开发期握手永远不完成、全部实时推送
        // （大屏 / 采集配置页 / OPC UA 节点值）一起没有值，而 HTTP 面完全正常。
        '/api': { target: DEV_API_TARGET, changeOrigin: true, ws: true },
        '/oss': { target: DEV_API_TARGET, changeOrigin: true },
      },
    },
    build: {
      target: 'es2022',
      sourcemap: true,
      // 分块硬限由 chunkBudget 执行，首屏 gzip 由 CI 单独计量。
      chunkSizeWarningLimit: CHUNK_WARNING_LIMIT_KB,
    },
  }
})

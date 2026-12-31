/// <reference types="vite/client" />

/** @fileoverview 应用构建环境变量与 Vue 单文件组件模块类型声明。 */

/** 应用支持的构建期环境变量定义。 */
interface ImportMetaEnv {
  readonly VITE_AI_ENABLED?: string
  readonly VITE_KNOWLEDGE_CHAT_MAX_ACTIVE_LIVE_CARDS?: string
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue'

  const component: DefineComponent<Record<string, unknown>, unknown, unknown>
  export default component
}

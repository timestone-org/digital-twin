/// <reference types="vite/client" />

/**
 * @fileoverview Vue 单文件组件模块类型声明，供模块包类型检查解析 `.vue` 导入。
 */
declare module '*.vue' {
  import type { DefineComponent } from 'vue'

  const component: DefineComponent<Record<string, unknown>, unknown, unknown>
  export default component
}

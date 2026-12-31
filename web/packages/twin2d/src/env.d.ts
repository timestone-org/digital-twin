/**
 * @fileoverview 2D 孪生包使用的 Vue 组件与原始 SVG 资源模块类型声明。
 */

declare module '*.vue' {
  import type { DefineComponent } from 'vue'

  const component: DefineComponent<Record<string, unknown>, unknown, unknown>
  export default component
}

declare module '*.svg?raw' {
  const content: string
  export default content
}

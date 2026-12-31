/** @fileoverview Vue 单文件组件模块通配类型声明。 */
declare module '*.vue' {
  import type { DefineComponent } from 'vue'

  const component: DefineComponent<Record<string, unknown>, unknown, unknown>
  export default component
}

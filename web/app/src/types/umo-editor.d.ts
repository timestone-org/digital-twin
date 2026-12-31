/** @fileoverview 富文本编辑器的最小本地模块类型声明。 */
declare module '@umoteam/editor' {
  import type { Component } from 'vue'
  import type { Editor as TiptapEditor } from '@tiptap/core'

  /** 编辑器多语言标签映射。 */
  export interface UmoLabelMap {
    en_US: string
    zh_CN: string
  }

  /** 编辑器纸张尺寸选项。 */
  export interface UmoPageSize {
    label: string | UmoLabelMap
    width: number
    height: number
    default?: boolean
  }

  /** 编辑器字体配置项。 */
  export interface UmoFontOption {
    label: string | UmoLabelMap
    value: string | null
  }

  /** 编辑器行高配置项。 */
  export interface UmoLineHeightOption {
    label: string | UmoLabelMap
    value: number
    default?: boolean
  }

  /** 编辑器初始化选项。 */
  export interface UmoEditorOptions {
    cdnUrl?: string
    dicts?: {
      fonts?: UmoFontOption[]
      lineHeights?: UmoLineHeightOption[]
      pageSizes?: UmoPageSize[]
    }
    disableExtensions?: string[]
    document?: {
      autoSave?: { enabled?: boolean; interval?: number }
      content?: string | Record<string, unknown>
      placeholder?: string
      readOnly?: boolean
      title?: string
    }
    extensions?: unknown[]
    locale?: string
    onFileDelete?: (id: string, url: string) => void
    onFileUpload?: (file: File) => Promise<{ id: string; url: string }>
    onSave?: () => Promise<{
      message?: string
      showMessage?: boolean
      status: 'success' | 'error'
    }>
    page?: Record<string, unknown>
    toolbar?: {
      showSaveLabel?: boolean
      menus?: (
        'base' | 'insert' | 'table' | 'tools' | 'page' | 'view' | 'export'
      )[]
    }
  }

  /** 编辑器运行时页面设置。 */
  export interface UmoRuntimePage {
    autoWidth?: boolean
    margin?: { top: number; bottom: number; left: number; right: number }
    orientation?: 'portrait' | 'landscape'
    size?: UmoPageSize
    zoomLevel?: number
  }

  /** 编辑器实例对外方法集合。 */
  export interface UmoEditorInstance {
    /** 读取当前文档的 JSON 结构。 */
    getJSON(): Record<string, unknown>
    /** 读取当前页面布局设置。 */
    getPage?(): UmoRuntimePage
    /**
     * 设置编辑器文档内容。
     * @param content 文档内容字符串或 JSON 对象
     */
    setContent(content: string | Record<string, unknown>): void
    /**
     * 更新页面布局选项。
     * @param options 页面设置参数对象
     */
    setPage?(options: Record<string, unknown>): void
    /**
     * 切换编辑器只读状态。
     * @param readOnly 是否设为只读模式
     */
    setReadOnly?(readOnly: boolean): void
    /**
     * 配置页面水印选项。
     * @param options 水印配置参数对象
     */
    setWatermark?(options: Record<string, unknown>): void
  }

  export const UmoEditor: Component
  export default UmoEditor

  /** 编辑器创建完成事件的载荷。 */
  export interface UmoCreatedPayload {
    editor?: TiptapEditor
  }
}

declare module '@umoteam/editor/style' {
  const content: string
  export default content
}

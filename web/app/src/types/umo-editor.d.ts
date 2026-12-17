/** @fileoverview `@umoteam/editor` 11.1.1 的最小本地类型声明。 */
declare module '@umoteam/editor' {
  import type { Component } from 'vue'
  import type { Editor as TiptapEditor } from '@tiptap/core'

  export interface UmoLabelMap {
    en_US: string
    zh_CN: string
  }

  export interface UmoPageSize {
    label: string | UmoLabelMap
    width: number
    height: number
    default?: boolean
  }

  export interface UmoFontOption {
    label: string | UmoLabelMap
    value: string | null
  }

  export interface UmoLineHeightOption {
    label: string | UmoLabelMap
    value: number
    default?: boolean
  }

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

  export interface UmoRuntimePage {
    autoWidth?: boolean
    margin?: { top: number; bottom: number; left: number; right: number }
    orientation?: 'portrait' | 'landscape'
    size?: UmoPageSize
    zoomLevel?: number
  }

  export interface UmoEditorInstance {
    getJSON(): Record<string, unknown>
    getPage?(): UmoRuntimePage
    setContent(content: string | Record<string, unknown>): void
    setPage?(options: Record<string, unknown>): void
    setReadOnly?(readOnly: boolean): void
    setWatermark?(options: Record<string, unknown>): void
  }

  export const UmoEditor: Component
  export default UmoEditor

  export interface UmoCreatedPayload {
    editor?: TiptapEditor
  }
}

declare module '@umoteam/editor/style' {
  const content: string
  export default content
}

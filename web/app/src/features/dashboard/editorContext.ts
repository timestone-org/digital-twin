/** @fileoverview 编辑器向配置控件下发项目标识、画布卡片默认外观与子编辑器入口的注入契约。 */
import { inject, type InjectionKey, type Ref } from 'vue'
import type { ModuleSubEditor } from '@dt/contracts'

// 当前编辑大屏所属项目标识的注入键
export const EDITOR_PROJECT_ID_KEY: InjectionKey<Ref<string | null>> = Symbol(
  'dt-editor-project-id',
)

/** 获取当前编辑大屏所属项目标识的响应式引用，未提供时返回 null。 */
export function useEditorProjectId(): Ref<string | null> | null {
  return inject(EDITOR_PROJECT_ID_KEY, null)
}

// 画布级卡片外观默认配置的注入键
export const EDITOR_CANVAS_CARD_KEY: InjectionKey<Ref<unknown>> = Symbol(
  'dt-editor-canvas-card',
)

/** 获取画布级卡片外观默认配置的响应式引用，未提供时返回 null。 */
export function useCanvasCardDefault(): Ref<unknown> | null {
  return inject(EDITOR_CANVAS_CARD_KEY, null)
}

/** 打开模块整页子编辑器的回调函数类型。 */
export type OpenSubEditor = (subEditor: ModuleSubEditor) => void

// 模块整页子编辑器入口的注入键
export const EDITOR_SUB_EDITOR_KEY: InjectionKey<OpenSubEditor> = Symbol(
  'dt-editor-sub-editor',
)

/** 获取模块子编辑器入口回调，未提供时返回 null。 */
export function useOpenSubEditor(): OpenSubEditor | null {
  return inject(EDITOR_SUB_EDITOR_KEY, null)
}

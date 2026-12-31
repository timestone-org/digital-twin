/**
 * @fileoverview 大屏编辑器助手工作面各模块共享的依赖接口与类型定义。
 */
import type { ReadRenderedSeries } from '@/runtime/renderedSeries'
import type { GetModuleManifest } from '@dt/runtime'

import type { DashboardEditor } from '@/composables/useDashboardEditor'
import type { SaveOutcome } from '@/features/ai/saveTool'
import type { ReadPointSample } from '@/runtime/bindingReader'
import type { ArrangeActions } from './editorArrange'
import type { EditorActions } from './editorActions'
import type { EditorChrome } from './useEditorChrome'

/** 绑点与配置工具所需的编辑器依赖。 */
export interface EditorSurfaceDeps {
  editor: DashboardEditor
  actions: EditorActions
  getManifest: GetModuleManifest
}

/** 整屏外观默认值与联动规则的元数据读写接口。 */
export type MetaChrome = Pick<
  EditorChrome,
  'card' | 'rules' | 'setCard' | 'setInteractions'
>

/** 整屏外观与联动工具所需的依赖。 */
export interface MetaSurfaceDeps extends EditorSurfaceDeps {
  chrome: MetaChrome
}

/** 组态与画布截图工具所需的依赖。 */
export interface ComposeDeps extends EditorSurfaceDeps {
  arrange: ArrangeActions
  /** 画布舞台元素；未挂载时返回 null。 */
  stageEl: () => HTMLElement | null
}

/** 大屏编辑器助手工作面的完整工具依赖。 */
export interface EditorToolDeps extends ComposeDeps, MetaSurfaceDeps {
  /** 画布当前渲染所用的时序数据读取函数。 */
  readSeries?: ReadRenderedSeries
  readSample: ReadPointSample
  /** 执行当前页面保存流程的函数。 */
  save: () => Promise<SaveOutcome>
  /** 当前已落库的行版本号；未加载时返回 null。 */
  savedVersion: () => number | null
}

/** @fileoverview 编辑器周边接线：预览、右键菜单、导出、助手与快捷键。 */
import type { ReadRenderedSeries } from '@/runtime/renderedSeries'
import { ref, type Ref } from 'vue'
import type { DashboardPayload } from '@dt/contracts'
import type { DesignSize, GetModuleManifest } from '@dt/runtime'

import { useAiPanel, type AiPanel } from '@/composables/useAiPanel'
import type { DashboardEditor } from '@/composables/useDashboardEditor'
import type {
  EditorGridConfig,
  SnapConfig,
} from '@/features/dashboard/canvasSnap'
import type { CanvasZoom } from '@/features/dashboard/canvasZoom'
import type { SaveOutcome } from '@/features/ai/saveTool'
import type { ReadPointSample } from '@/runtime/bindingReader'
import { createEditorSurface } from './aiSurface'
import type { MetaChrome } from './aiSurfaceTypes'
import type { EditorActions } from './editorActions'
import type { ArrangeActions } from './editorArrange'
import { useEditorHotkeys } from './useEditorHotkeys'
import {
  useEditorContextMenu,
  type EditorContextMenu,
} from './useEditorContextMenu'
import { exportDashboardFile } from './editorDashboardExport'

export interface EditorExtrasDeps {
  editor: DashboardEditor
  actions: EditorActions
  arrange: ArrangeActions
  /** 整屏外观缺省与联动规则的读写口；助手那两半改的是元数据轴。 */
  chrome: MetaChrome
  dashboard: Ref<DashboardPayload | null>
  design: () => DesignSize
  snap: () => SnapConfig
  grid: () => EditorGridConfig
  zoom: Ref<CanvasZoom>
  fitScale: () => number
  /** 带确认的整批删除。 */
  removeSelected: () => void
  /** 切换节点的画布锁定状态。 */
  toggleLock?: (nodeId: string) => void
  /** 从右键重叠图层列表精准选中（必要时解锁）目标节点。 */
  selectOverlap?: (nodeId: string) => void
  /** 进某个节点的子编辑器；右键菜单那条走它，与属性面板同一个出口。 */
  openSubEditor: (nodeId: string) => void
  /** Esc 的前置出口（关挑点面板）。 */
  consumePicker: () => boolean
  modalOpen?: () => boolean
  /** 统一保存出口；助手将回执中的失败原因交还调用方。 */
  save: () => Promise<SaveOutcome>
  /** 确认弹窗宿主；由页面统一注入。 */
  confirm: {
    ask: (input: {
      title: string
      message: string
      confirmText: string
      danger: boolean
    }) => Promise<boolean>
  }
  stageEl: () => HTMLElement | null
  centerOn: (nodeId: string) => void
  onExportFailed: (message: string) => void
  getManifest: GetModuleManifest
  dashboardId: () => string | null
  /** 助手与画布共用快照缓存，避免两处读数不一致。 */
  readSeries?: ReadRenderedSeries
  readSample: ReadPointSample
}

export interface EditorExtras {
  exportOpen: Ref<boolean>
  previewOpen: Ref<boolean>
  helpOpen: Ref<boolean>
  contextMenu: EditorContextMenu
  exportJson: () => void
  confirmExport: (includePointBindings: boolean) => Promise<void>
  /** 未部署助手时入口隐藏，见 features/ai/ports.ts。 */
  ai: AiPanel
}

/**
 * 助手的工作面要认得画布节点是什么模块，所以清单解析器也要给它。
 * @param deps 页面周边件的依赖
 */
function aiPanelOf(deps: EditorExtrasDeps): AiPanel {
  return useAiPanel({
    surface: () =>
      createEditorSurface({
        editor: deps.editor,
        actions: deps.actions,
        arrange: deps.arrange,
        chrome: deps.chrome,
        stageEl: deps.stageEl,
        getManifest: deps.getManifest,
        readSample: deps.readSample,
        ...(deps.readSeries === undefined
          ? {}
          : { readSeries: deps.readSeries }),
        save: deps.save,
        savedVersion: () => deps.dashboard.value?.rowVersion ?? null,
      }),
    refId: deps.dashboardId,
  })
}

/** 右键菜单与快捷键共用同一批动作出口，删除同样先过确认弹窗。 */
function contextMenuOf(deps: EditorExtrasDeps): EditorContextMenu {
  return useEditorContextMenu({
    editor: deps.editor,
    actions: deps.actions,
    arrange: deps.arrange,
    getManifest: deps.getManifest,
    openSubEditor: deps.openSubEditor,
    centerOn: deps.centerOn,
    removeSelected: deps.removeSelected,
    ...(deps.toggleLock === undefined ? {} : { toggleLock: deps.toggleLock }),
    ...(deps.selectOverlap === undefined
      ? {}
      : { selectOverlap: deps.selectOverlap }),
    zoom: deps.zoom,
  })
}

export function useEditorExtras(deps: EditorExtrasDeps): EditorExtras {
  const previewOpen = ref(false)
  const exportOpen = ref(false)

  // ⚠ 助手与工具栏共用保存出口，确保清草稿与缩略图一致
  const ai = aiPanelOf(deps)

  // 快捷键：帮助/预览/导出任一浮层打开时全让位，Esc 先关浮层再收挑点面板
  const { helpOpen } = useEditorHotkeys({
    editor: deps.editor,
    arrange: deps.arrange,
    save: () => void deps.save(),
    removeSelected: deps.removeSelected,
    design: deps.design,
    snap: deps.snap,
    grid: deps.grid,
    zoom: deps.zoom,
    fitScale: deps.fitScale,
    modalOpen: () =>
      previewOpen.value || exportOpen.value || deps.modalOpen?.() === true,
    escapeFirst: () => {
      if (previewOpen.value) {
        previewOpen.value = false
        return true
      }
      if (exportOpen.value) {
        exportOpen.value = false
        return true
      }
      return deps.consumePicker()
    },
  })

  return {
    exportOpen,
    previewOpen,
    helpOpen,
    contextMenu: contextMenuOf(deps),
    exportJson: () => {
      exportOpen.value = true
    },
    confirmExport: async (includePointBindings) => {
      if (!exportOpen.value) return
      exportOpen.value = false
      const current = deps.dashboard.value
      if (current !== null)
        await exportDashboardFile(
          current,
          includePointBindings,
          deps.onExportFailed,
        )
    },
    ai,
  }
}

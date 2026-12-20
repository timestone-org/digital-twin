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

/** 编辑器周边能力装配所需的依赖集合。 */
export interface EditorExtrasDeps {
  editor: DashboardEditor
  actions: EditorActions
  arrange: ArrangeActions
  /** 整屏外观缺省与联动规则的读写口。 */
  chrome: MetaChrome
  dashboard: Ref<DashboardPayload | null>
  design: () => DesignSize
  snap: () => SnapConfig
  grid: () => EditorGridConfig
  zoom: Ref<CanvasZoom>
  fitScale: () => number
  /** 带确认的整批删除动作。 */
  removeSelected: () => void
  /** 切换节点的画布锁定状态。 */
  toggleLock?: (nodeId: string) => void
  /** 从重叠图层列表中精准选中目标节点。 */
  selectOverlap?: (nodeId: string) => void
  /** 打开指定节点的子编辑器。 */
  openSubEditor: (nodeId: string) => void
  /** 取消键触发时优先消费挑点覆盖层。 */
  consumePicker: () => boolean
  modalOpen?: () => boolean
  /** 统一保存出口。 */
  save: () => Promise<SaveOutcome>
  /** 确认弹窗调用入口。 */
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
  /** 序列数据读取接口，供助手与画布共享读数。 */
  readSeries?: ReadRenderedSeries
  readSample: ReadPointSample
}

/** 编辑器周边能力的状态与操作出口。 */
export interface EditorExtras {
  exportOpen: Ref<boolean>
  previewOpen: Ref<boolean>
  helpOpen: Ref<boolean>
  contextMenu: EditorContextMenu
  exportJson: () => void
  confirmExport: (includePointBindings: boolean) => Promise<void>
  /** 智能助手面板控制器。 */
  ai: AiPanel
}

/**
 * 创建与当前大屏编辑状态绑定的智能助手面板控制器。
 * @param deps 页面周边能力依赖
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

/**
 * 创建与当前编辑器动作绑定的右键菜单控制器。
 * @param deps 页面周边能力依赖
 */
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

/**
 * 装配编辑器预览、导出、右键菜单、智能助手与快捷键能力。
 * @param deps 页面周边能力依赖
 */
export function useEditorExtras(deps: EditorExtrasDeps): EditorExtras {
  const previewOpen = ref(false)
  const exportOpen = ref(false)

  const ai = aiPanelOf(deps)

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

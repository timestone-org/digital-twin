/**
 * @fileoverview 将编辑器状态、排布动作与缩放控制接入快捷键系统，并管理快捷键帮助弹窗开关。
 */
import { ref, type Ref } from 'vue'
import type { DesignSize } from '@dt/runtime'

import type { DashboardEditor } from '@/composables/useDashboardEditor'
import {
  snapStep,
  type EditorGridConfig,
  type SnapConfig,
} from '@/features/dashboard/canvasSnap'
import { stepZoom, type CanvasZoom } from '@/features/dashboard/canvasZoom'
import type { ArrangeActions } from './editorArrange'
import {
  useEditorShortcuts,
  type EditorShortcutHandlers,
  type NudgeStep,
} from './useEditorShortcuts'

/** 页面级快捷键装配所需的依赖集合。 */
export interface EditorHotkeyDeps {
  editor: DashboardEditor
  arrange: ArrangeActions
  save: () => void
  /** 带确认的整批删除动作。 */
  removeSelected: () => void
  design: () => DesignSize
  snap: () => SnapConfig
  grid: () => EditorGridConfig
  zoom: Ref<CanvasZoom>
  /** 获取适应窗口时的实际缩放倍率。 */
  fitScale?: () => number
  modalOpen?: () => boolean
  /** 优先消费页面覆盖层的取消操作。 */
  escapeFirst: () => boolean
}

const COARSE_FACTOR = 10 // Shift 粗调的步进倍数

/**
 * 按指定步长档位微调选中节点位置。
 * @param deps 快捷键依赖
 * @param dx 横向方向系数
 * @param dy 纵向方向系数
 * @param step 微调步长档位
 */
function nudgeBy(
  deps: EditorHotkeyDeps,
  dx: number,
  dy: number,
  step: NudgeStep,
): void {
  const base =
    step === 'fine'
      ? { x: 1, y: 1 }
      : snapStep(deps.design(), deps.grid(), deps.snap())
  const factor = step === 'coarse' ? COARSE_FACTOR : 1
  deps.arrange.nudgeSelected(
    Math.round(dx * base.x * factor),
    Math.round(dy * base.y * factor),
  )
}

/**
 * 构建层序调整快捷键处理器。
 * @param arrange 排布动作集合
 */
function orderHandlers(
  arrange: ArrangeActions,
): Pick<
  EditorShortcutHandlers,
  'orderForward' | 'orderBackward' | 'orderFront' | 'orderBack'
> {
  return {
    orderForward: arrange.bringSelectedForward,
    orderBackward: arrange.sendSelectedBackward,
    orderFront: arrange.bringSelectedToFront,
    orderBack: arrange.sendSelectedToBack,
  }
}

/**
 * 构建画布缩放快捷键处理器。
 * @param deps 快捷键依赖
 */
function zoomHandlers(
  deps: EditorHotkeyDeps,
): Pick<EditorShortcutHandlers, 'zoomStep' | 'zoomReset' | 'zoomFit'> {
  return {
    zoomStep: (direction) => {
      deps.zoom.value = stepZoom(
        deps.zoom.value ?? deps.fitScale?.() ?? 1,
        direction,
      )
    },
    zoomReset: () => {
      deps.zoom.value = 1
    },
    zoomFit: () => {
      deps.zoom.value = null
    },
  }
}

/**
 * 注册页面级编辑器快捷键并管理帮助弹窗状态。
 * @param deps 快捷键依赖
 */
export function useEditorHotkeys(deps: EditorHotkeyDeps): {
  helpOpen: Ref<boolean>
} {
  const helpOpen = ref(false)

  /** 按帮助弹窗、前置覆盖层、清空选中的顺序处理取消键。 */
  function onEscape(): void {
    if (helpOpen.value) {
      helpOpen.value = false
      return
    }
    if (deps.escapeFirst()) return
    deps.editor.select(null)
  }

  useEditorShortcuts({
    handlers: {
      save: deps.save,
      undo: deps.editor.undo,
      redo: deps.editor.redo,
      copy: () => void deps.arrange.copySelected(),
      paste: () => void deps.arrange.pasteClipboard(),
      duplicate: deps.arrange.duplicateSelected,
      remove: deps.removeSelected,
      selectAll: deps.arrange.selectAllTop,
      escape: onEscape,
      nudge: (dx, dy, step) => {
        nudgeBy(deps, dx, dy, step)
      },
      ...orderHandlers(deps.arrange),
      ...zoomHandlers(deps),
      help: () => {
        helpOpen.value = true
      },
    },
    suspended: () => helpOpen.value || deps.modalOpen?.() === true,
  })

  return { helpOpen }
}

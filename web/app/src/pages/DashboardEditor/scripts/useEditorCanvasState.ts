/**
 * @fileoverview 大屏编辑画布的尺寸、缩放与组件句柄状态。
 */
import type { DashboardPayload } from '@dt/contracts'
import { designSize } from '@dt/runtime'
import { computed, ref, type Ref } from 'vue'

import type { CanvasZoom } from '@/features/dashboard/canvasZoom'
import { clampDesignExtent } from '@/features/dashboard/designExtent'
import type EditorCanvas from '../components/EditorCanvas.vue'
import type { EditorMetaDraft } from './useEditorMeta'

/**
 * 管理画布设计尺寸、缩放状态与画布组件控制句柄，尺寸优先取草稿值。
 * @param dashboard 已保存的大屏载荷
 * @param draft 页面设置的元数据草稿
 */
export function useEditorCanvasState(
  dashboard: Readonly<Ref<DashboardPayload | null>>,
  draft: Readonly<Ref<EditorMetaDraft | null>>,
) {
  /**
   * 将设计尺寸分量规整为有效数值。
   * @param value 原始尺寸值
   */
  const extentOf = (value: number | undefined): number =>
    value === undefined ? 0 : clampDesignExtent(value)
  const design = computed(() =>
    designSize(
      extentOf(draft.value?.designWidth ?? dashboard.value?.designWidth),
      extentOf(draft.value?.designHeight ?? dashboard.value?.designHeight),
    ),
  )
  const zoom = ref<CanvasZoom>(null)
  const canvasRef = ref<InstanceType<typeof EditorCanvas> | null>(null)
  const fitScale = computed(() => canvasRef.value?.fitScale ?? 1)
  /**
   * 将指定节点居中定位到画布视口内。
   * @param nodeId 目标节点标识
   */
  const centerOn = (nodeId: string): void =>
    void canvasRef.value?.centerOn(nodeId)

  return { design, zoom, canvasRef, fitScale, centerOn }
}

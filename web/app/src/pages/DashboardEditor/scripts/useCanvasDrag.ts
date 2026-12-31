/**
 * @fileoverview 管理画布拖动与缩放会话的运行态，提供实时几何更新、对齐辅助线、悬停容器与会话启停控制。
 */
import { onUnmounted, ref } from 'vue'

import type { GuideLine } from '@/features/dashboard/canvasSnap'
import {
  startDrag,
  stopDrag,
  type CanvasDrag,
  type CanvasDragOptions,
  type DragReadout,
  type DragRuntime,
} from './canvasDrag'

/**
 * 创建画布拖动与缩放会话控制器。
 * @param options 拖动与缩放会话配置及变更回调
 */
export function useCanvasDrag(options: CanvasDragOptions): CanvasDrag {
  const runtime: DragRuntime = {
    options,
    isDragging: ref(false),
    guides: ref<GuideLine[]>([]),
    readout: ref<DragReadout | null>(null),
    hoverContainerId: ref<string | null>(null),
    session: null,
    listeners: null,
  }

  onUnmounted(() => stopDrag(runtime))

  return {
    isDragging: runtime.isDragging,
    guides: runtime.guides,
    readout: runtime.readout,
    hoverContainerId: runtime.hoverContainerId,
    start: (session) => startDrag(runtime, session),
    stop: () => stopDrag(runtime),
  }
}

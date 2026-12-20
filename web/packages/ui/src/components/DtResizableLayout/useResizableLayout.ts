/** @fileoverview 将布局尺寸、指针调整与本地偏好连接到组件生命周期。 */
import { onUnmounted, ref, watch } from 'vue'
import { createLayoutDrag } from './layoutDrag'
import {
  initialShares,
  readShares,
  resizePair,
  writeShares,
} from './layoutSizes'
import { useLayoutGeometry, type LayoutOptions } from './useLayoutGeometry'

/**
 * 管理可调整布局的尺寸、拖动与持久化状态。
 * @param options 布局配置选项
 */
export function useResizableLayout(options: LayoutOptions) {
  const shares = ref(initialShares(options.panes))
  const geometry = useLayoutGeometry(options, shares, () => drag.stop())
  /** 计算当前布局对应的存储键名。 */
  const storageKey = (): string | undefined =>
    layoutStorageKey(options, geometry.direction.value)
  /** 持久化当前区块份额。 */
  const commit = (): void =>
    writeShares(options.panes, shares.value, storageKey())
  const drag = createLayoutDrag(
    () => ({
      direction: geometry.direction.value,
      ...geometry.allocation.value,
    }),
    (sizes) => {
      shares.value = sizes
    },
    commit,
  )
  /**
   * 按增量微调指定分隔条两侧区块尺寸。
   * @param index 分隔条索引
   * @param delta 调整增量
   */
  function nudge(index: number, delta: number): void {
    const { sizes, minimums, maximums } = geometry.allocation.value
    shares.value = resizePair(
      sizes,
      minimums,
      index,
      (sizes[index] ?? 0) + delta,
      maximums,
    )
    commit()
  }
  /** 重置全部区块为初始份额。 */
  function reset(): void {
    drag.stop()
    shares.value = initialShares(options.panes)
    commit()
  }
  watch(
    () => JSON.stringify([options.panes, storageKey()]),
    () => {
      drag.stop()
      shares.value = readShares(options.panes, storageKey())
    },
    { immediate: true },
  )
  onUnmounted(drag.stop)
  return {
    ...geometry,
    isResizing: drag.isResizing,
    startDrag: drag.start,
    nudge,
    reset,
  }
}

/**
 * 生成包含方向与可见区块的存储键名。
 * @param options 布局配置选项
 * @param direction 当前布局方向
 */
function layoutStorageKey(
  options: LayoutOptions,
  direction: string,
): string | undefined {
  if (!options.storageKey) return undefined
  const visible = options.panes
    .map((pane) => encodeURIComponent(pane.id))
    .join(',')
  return `${options.storageKey}.${direction}.${visible}`
}

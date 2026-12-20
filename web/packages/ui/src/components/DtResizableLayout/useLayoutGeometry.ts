/** @fileoverview 布局宿主尺寸观察和栅格尺寸派生。 */
import {
  computed,
  onMounted,
  onUnmounted,
  ref,
  type CSSProperties,
  type Ref,
} from 'vue'
import {
  allocateSizes,
  HANDLE_SIZE_PX,
  pairLimits,
  type LayoutDirection,
  type ResizablePane,
} from './layoutSizes'

/** 可调整布局的配置选项。 */
export interface LayoutOptions {
  panes: readonly ResizablePane[]
  direction: LayoutDirection
  stackAt: number
  storageKey?: string | undefined
}

/**
 * 观察宿主元素尺寸变化。
 * @param onResize 尺寸变化回调
 */
function useMeasuredSize(onResize: () => void) {
  const host = ref<HTMLElement | null>(null)
  const width = ref(1024)
  const height = ref(600)
  let observer: ResizeObserver | null = null
  /** 测量宿主元素当前宽高并通知变化。 */
  function measure(): void {
    const rect = host.value?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return
    if (rect.width !== width.value || rect.height !== height.value) onResize()
    width.value = rect.width
    height.value = rect.height
  }
  onMounted(() => {
    measure()
    if (typeof ResizeObserver !== 'undefined' && host.value) {
      observer = new ResizeObserver(measure)
      observer.observe(host.value)
    }
    window.addEventListener('resize', measure)
  })
  onUnmounted(() => {
    observer?.disconnect()
    window.removeEventListener('resize', measure)
  })
  return { host, width, height }
}

/**
 * 计算布局方向、尺寸分配与栅格样式。
 * @param options 布局配置选项
 * @param shares 当前区块份额引用
 * @param onResize 尺寸变化回调
 */
export function useLayoutGeometry(
  options: LayoutOptions,
  shares: Ref<number[]>,
  onResize: () => void,
) {
  const measured = useMeasuredSize(onResize)
  const direction = computed<LayoutDirection>(() =>
    options.direction === 'horizontal' &&
    options.stackAt > 0 &&
    measured.width.value < options.stackAt
      ? 'vertical'
      : options.direction,
  )
  const extent = computed(() =>
    direction.value === 'horizontal'
      ? measured.width.value
      : measured.height.value,
  )
  const handleSize = computed(() =>
    options.panes.length < 2
      ? 0
      : Math.min(HANDLE_SIZE_PX, extent.value / (options.panes.length * 2 - 1)),
  )
  const allocation = computed(() =>
    allocateSizes(
      shares.value,
      options.panes,
      extent.value - Math.max(0, options.panes.length - 1) * handleSize.value,
    ),
  )
  const style = computed(() =>
    gridStyle(allocation.value.sizes, handleSize.value, direction.value),
  )
  return {
    host: measured.host,
    direction,
    allocation,
    style,
    sizes: computed(() => allocation.value.sizes),
    limits: (index: number) =>
      pairLimits(
        allocation.value.sizes,
        allocation.value.minimums,
        index,
        allocation.value.maximums,
      ),
  }
}

/**
 * 生成栅格布局的内联样式。
 * @param sizes 各区块尺寸
 * @param handleSize 分隔条尺寸
 * @param direction 布局方向
 */
function gridStyle(
  sizes: readonly number[],
  handleSize: number,
  direction: LayoutDirection,
): CSSProperties {
  const tracks =
    sizes.map((size) => `${size}px`).join(` ${handleSize}px `) ||
    'minmax(0, 1fr)'
  return direction === 'horizontal'
    ? { gridTemplateColumns: tracks, gridTemplateRows: 'minmax(0, 1fr)' }
    : { gridTemplateRows: tracks, gridTemplateColumns: 'minmax(0, 1fr)' }
}

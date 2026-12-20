/** @fileoverview 锚定浮层的开合状态、挂载目标与定位控制。 */
import { nextTick, onDeactivated, ref } from 'vue'
import type { Ref } from 'vue'
import { measureAnchored } from './placement'
import type { DtOverlayAlign, DtOverlaySide } from './placement'
import { useOverlayTracking } from './useOverlayTracking'

/** 锚定浮层组合式函数的配置项。 */
export interface AnchoredOverlayOptions {
  /** 触发器元素引用。 */
  trigger: Ref<HTMLElement | null>
  /** 浮层面板元素引用。 */
  panel: Ref<HTMLElement | null>
  side: () => DtOverlaySide
  align: () => DtOverlayAlign
  /** 点击触发器与浮层外部区域时的关闭回调。 */
  onOutside: () => void
}

/** 锚定浮层对外暴露的状态与控制方法。 */
export interface AnchoredOverlay {
  isOpen: Ref<boolean>
  /** 浮层挂载目标。 */
  host: Ref<string | HTMLElement>
  style: Ref<Record<string, string>>
  /** 实际展开方向，可能与首选方向相反。 */
  side: Ref<DtOverlaySide>
  arrowOffset: Ref<number>
  open: () => void
  close: () => void
  reposition: () => void
}

/**
 * 管理锚定浮层的开合、挂载目标、方向定位与外部点击收起。
 * @param options 浮层元素引用与行为配置
 */
export function useAnchoredOverlay(
  options: AnchoredOverlayOptions,
): AnchoredOverlay {
  const { trigger, panel } = options
  const isOpen = ref(false)
  const host = ref<string | HTMLElement>('body')
  const style = ref<Record<string, string>>({})
  const side = ref<DtOverlaySide>(options.side())
  const arrowOffset = ref(0)

  /** 重新计算浮层定位样式、方向与箭头偏移。 */
  function reposition(): void {
    if (!isOpen.value) return
    const placed = measureAnchored({
      trigger: trigger.value,
      overlay: panel.value,
      side: options.side(),
      align: options.align(),
    })
    if (placed === null) return
    style.value = placed.style
    side.value = placed.side
    arrowOffset.value = placed.arrowOffset
  }

  /** 收起浮层并停止视口与外部点击监听。 */
  function close(): void {
    if (!isOpen.value) return
    isOpen.value = false
    tracking.stop()
  }

  const tracking = useOverlayTracking({
    reposition,
    onOutside: () => {
      options.onOutside()
    },
  })
  onDeactivated(() => {
    if (isOpen.value) options.onOutside()
    close()
  })

  /** 解析浮层挂载目标。 */
  function resolveHost(): string | HTMLElement {
    return trigger.value?.closest<HTMLElement>('.dt-modal__panel') ?? 'body'
  }

  /** 展开浮层并启动定位跟踪。 */
  function open(): void {
    if (isOpen.value) return
    host.value = resolveHost()
    isOpen.value = true
    tracking.start(() => [trigger.value, panel.value])
    reposition()
    void nextTick(reposition)
  }

  return { isOpen, host, style, side, arrowOffset, open, close, reposition }
}

/** @fileoverview 下拉菜单浮层的开合、挂载目标与定位状态管理。 */
import { nextTick, onDeactivated, ref } from 'vue'
import type { Ref } from 'vue'
import { measureMenu, type DtSelectMenuWidth } from '../../overlay/placement'
import { useOverlayTracking } from '../../overlay/useOverlayTracking'

/** 浮层组件暴露的控制句柄。 */
export interface MenuHandle {
  el: HTMLElement | null
  focusSearch: () => void
  scrollActiveIntoView: () => void
}

/** 下拉浮层状态管理的配置选项。 */
export interface SelectMenuOptions {
  placement: () => 'bottom' | 'top'
  /** 展开时是否聚焦搜索框。 */
  hasSearch: () => boolean
  /** 获取展开时的初始高亮下标。 */
  initialIndex: () => number
  /** 浮层宽度模式。 */
  menuWidth?: () => DtSelectMenuWidth
}

/** 下拉浮层状态管理返回对象。 */
export interface SelectMenu {
  isOpen: Ref<boolean>
  query: Ref<string>
  activeIndex: Ref<number>
  style: Ref<Record<string, string>>
  host: Ref<string | HTMLElement>
  root: Ref<HTMLElement | null>
  menu: Ref<MenuHandle | null>
  open: () => void
  close: () => void
  reposition: () => void
}

/**
 * 管理下拉浮层的开合、定位与外部点击监听。
 * @param options 浮层配置选项
 */
export function useSelectMenu(options: SelectMenuOptions): SelectMenu {
  const isOpen = ref(false)
  const query = ref('')
  const activeIndex = ref(-1)
  const style = ref<Record<string, string>>({})
  const host = ref<string | HTMLElement>('body')
  const root = ref<HTMLElement | null>(null)
  const menu = ref<MenuHandle | null>(null)

  /** 重新计算浮层位置样式。 */
  function reposition(): void {
    if (!isOpen.value) return
    style.value = measureMenu({
      root: root.value,
      menuHeight: menu.value?.el?.offsetHeight ?? 0,
      menuMeasuredWidth: menu.value?.el?.offsetWidth ?? 0,
      placement: options.placement(),
      ...(options.menuWidth === undefined
        ? {}
        : { menuWidth: options.menuWidth() }),
    })
  }

  /** 关闭浮层并清理跟踪监听。 */
  function close(): void {
    if (!isOpen.value) return
    isOpen.value = false
    query.value = ''
    tracking.stop()
  }

  const tracking = useOverlayTracking({ reposition, onOutside: close })
  onDeactivated(close)

  /** 解析浮层的挂载目标。 */
  function resolveHost(): string | HTMLElement {
    return root.value?.closest<HTMLElement>('.dt-modal__panel') ?? 'body'
  }

  /** 打开浮层并启动位置与外部点击跟踪。 */
  function open(): void {
    if (isOpen.value) return
    host.value = resolveHost()
    isOpen.value = true
    query.value = ''
    activeIndex.value = options.initialIndex()
    tracking.start(() => [root.value, menu.value?.el ?? null])
    reposition()
    void nextTick(() => {
      reposition()
      if (options.hasSearch()) menu.value?.focusSearch()
      menu.value?.scrollActiveIntoView()
    })
  }

  const state = { isOpen, query, activeIndex, style, host, root, menu }
  return { ...state, open, close, reposition }
}

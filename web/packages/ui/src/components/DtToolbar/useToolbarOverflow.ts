/**
 * @fileoverview 管理工具栏容器与单项尺寸监听，输出实时可见项与溢出项划分。
 */
import type { DtToolbarItem } from '@dt/contracts'
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type ComputedRef,
  type Ref,
} from 'vue'
import {
  DEFAULT_TOOLBAR_GAP,
  DEFAULT_TOOLBAR_HYSTERESIS_PX,
  DEFAULT_TOOLBAR_ITEM_WIDTH,
  DEFAULT_TOOLBAR_SEPARATOR_WIDTH,
  DEFAULT_TOOLBAR_TRIGGER_WIDTH,
  planToolbarOverflow,
  type ToolbarMeasureEntry,
  type ToolbarOverflowPlan,
} from './overflow'

/** 工具栏溢出监听组合式函数的配置项。 */
export interface UseToolbarOverflowOptions {
  rootEl: Ref<HTMLElement | null>
  startEl: Ref<HTMLElement | null>
  endEl: Ref<HTMLElement | null>
  triggerEl: Ref<HTMLElement | null>
  items: () => readonly DtToolbarItem[]
  hasStart: () => boolean
  hasEnd: () => boolean
  gap: () => number
  maxWidth: () => number | undefined
}

/** 工具栏溢出监听返回的状态与控制方法。 */
export interface ToolbarOverflowState {
  plan: ComputedRef<ToolbarOverflowPlan>
  visibleItems: ComputedRef<readonly DtToolbarItem[]>
  overflowItems: ComputedRef<readonly DtToolbarItem[]>
  bindItemRef: (id: string, element: unknown) => void
  measureNow: () => void
}

/**
 * 读取元素的实际渲染宽度。
 * @param element 目标元素
 */
function readElementWidth(element: HTMLElement | null): number {
  if (element === null) return 0
  const rectWidth = element.getBoundingClientRect().width
  return Math.ceil(rectWidth > 0 ? rectWidth : element.offsetWidth)
}

/**
 * 采样当前可见工具项宽度并更新缓存。
 * @param itemElements 工具项元素映射
 * @param measuredWidths 工具项实测宽度缓存
 */
function sampleItemWidths(
  itemElements: ReadonlyMap<string, HTMLElement>,
  measuredWidths: Map<string, number>,
): boolean {
  let changed = false
  for (const [id, element] of itemElements.entries()) {
    const width = readElementWidth(element)
    if (width > 0 && measuredWidths.get(id) !== width) {
      measuredWidths.set(id, width)
      changed = true
    }
  }
  return changed
}

/**
 * 清理已移除或文案变更工具项的宽度缓存。
 * @param items 当前工具项列表
 * @param measuredWidths 工具项实测宽度缓存
 * @param labelSignatures 工具项文案快照映射
 */
function reconcileItemCache(
  items: readonly DtToolbarItem[],
  measuredWidths: Map<string, number>,
  labelSignatures: Map<string, string>,
): boolean {
  const aliveIds = new Set(items.map((item) => item.id))
  let changed = false

  for (const id of [...measuredWidths.keys()]) {
    if (!aliveIds.has(id)) {
      measuredWidths.delete(id)
      labelSignatures.delete(id)
      changed = true
    }
  }

  for (const item of items) {
    if (labelSignatures.get(item.id) !== item.label) {
      labelSignatures.set(item.id, item.label)
      measuredWidths.delete(item.id)
      changed = true
    }
  }

  return changed
}

/**
 * 将工具项列表与缓存宽度转换为布局测量条目。
 * @param items 当前工具项列表
 * @param measuredWidths 工具项实测宽度缓存
 */
function toMeasureEntries(
  items: readonly DtToolbarItem[],
  measuredWidths: ReadonlyMap<string, number>,
): ToolbarMeasureEntry[] {
  return items.map((item) => ({
    id: item.id,
    priority: item.priority,
    group: item.group,
    pinned: item.pinned,
    overflowOnly: item.overflowOnly,
    width:
      measuredWidths.get(item.id) ??
      item.minWidth ??
      DEFAULT_TOOLBAR_ITEM_WIDTH,
  }))
}

/**
 * 为非空目标元素创建尺寸变化观察器。
 * @param targets 待观察的元素列表
 * @param onResize 尺寸变化回调函数
 */
function observeTargets(
  targets: readonly (HTMLElement | null)[],
  onResize: () => void,
): ResizeObserver | null {
  if (typeof ResizeObserver === 'undefined') return null
  const observer = new ResizeObserver(onResize)
  for (const target of targets) {
    if (target !== null) observer.observe(target)
  }
  return observer
}

/**
 * 监听工具栏可用宽度并返回实时的可见项与溢出项划分。
 * @param options 监听所需的引用与参数访问器
 */
export function useToolbarOverflow(
  options: UseToolbarOverflowOptions,
): ToolbarOverflowState {
  const observedContainerWidth = ref(0)
  const startWidth = ref(0)
  const endWidth = ref(0)
  const triggerWidth = ref(DEFAULT_TOOLBAR_TRIGGER_WIDTH)
  const widthVersion = ref(0)

  const itemElements = new Map<string, HTMLElement>()
  const measuredWidths = new Map<string, number>()
  const labelSignatures = new Map<string, string>()
  let lastOverflowIds: ReadonlySet<string> = new Set()
  let observer: ResizeObserver | null = null

  /**
   * 绑定或解绑工具项对应的 DOM 元素引用。
   * @param id 工具项标识
   * @param element 模板引用回调传入的元素
   */
  const bindItemRef = (id: string, element: unknown): void => {
    if (element instanceof HTMLElement) itemElements.set(id, element)
    else itemElements.delete(id)
  }

  /** 同步容器、常驻区、触发按钮及可见项的实测宽度。 */
  function syncMeasurements(): void {
    const nextContainer = readElementWidth(options.rootEl.value)
    const nextStart = readElementWidth(options.startEl.value)
    const nextEnd = readElementWidth(options.endEl.value)
    const nextTrigger = readElementWidth(options.triggerEl.value)
    observedContainerWidth.value = nextContainer
    startWidth.value = nextStart
    endWidth.value = nextEnd
    if (nextTrigger > 0) triggerWidth.value = nextTrigger
    if (sampleItemWidths(itemElements, measuredWidths)) widthVersion.value += 1
  }

  /** 重建尺寸变化观察器并执行一次宽度同步。 */
  function reconnect(): void {
    observer?.disconnect()
    observer = observeTargets(
      [options.rootEl.value, options.startEl.value, options.endEl.value],
      syncMeasurements,
    )
    syncMeasurements()
  }

  watch(
    () => options.items().map((item) => `${item.id}:${item.label}`),
    () => {
      if (reconcileItemCache(options.items(), measuredWidths, labelSignatures))
        widthVersion.value += 1
    },
    { immediate: true },
  )

  const plan = computed<ToolbarOverflowPlan>(() => {
    void widthVersion.value
    return planToolbarOverflow({
      containerWidth: options.maxWidth() ?? observedContainerWidth.value,
      startWidth: startWidth.value,
      endWidth: endWidth.value,
      hasStart: options.hasStart(),
      hasEnd: options.hasEnd(),
      overflowTriggerWidth: triggerWidth.value,
      gap: options.gap() || DEFAULT_TOOLBAR_GAP,
      separatorWidth: DEFAULT_TOOLBAR_SEPARATOR_WIDTH,
      hysteresisPx: DEFAULT_TOOLBAR_HYSTERESIS_PX,
      previousOverflowIds: lastOverflowIds,
      items: toMeasureEntries(options.items(), measuredWidths),
    })
  })

  watch(
    plan,
    (next) => {
      lastOverflowIds = new Set(next.overflowIds)
      syncMeasurements()
    },
    { flush: 'post' },
  )
  watch([options.rootEl, options.startEl, options.endEl], reconnect, {
    flush: 'post',
  })

  const itemsById = computed(
    () => new Map(options.items().map((item) => [item.id, item])),
  )
  /**
   * 按标识列表顺序筛选对应的工具项对象。
   * @param ids 工具项标识列表
   */
  const pickItems = (ids: readonly string[]): readonly DtToolbarItem[] =>
    ids
      .map((id) => itemsById.value.get(id))
      .filter((item): item is DtToolbarItem => item !== undefined)
  const visibleItems = computed(() => pickItems(plan.value.visibleIds))
  const overflowItems = computed(() => pickItems(plan.value.overflowIds))

  onMounted(reconnect)
  onBeforeUnmount(() => {
    observer?.disconnect()
    observer = null
    itemElements.clear()
  })

  return {
    plan,
    visibleItems,
    overflowItems,
    bindItemRef,
    measureNow: syncMeasurements,
  }
}

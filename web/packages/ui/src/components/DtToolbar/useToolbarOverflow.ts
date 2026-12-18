/**
 * @fileoverview 管理 DtToolbar 的容器/插槽/单项宽度测量与 ResizeObserver 生命周期，
 * 卸载时断开所有观察器。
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

export interface ToolbarOverflowState {
  plan: ComputedRef<ToolbarOverflowPlan>
  visibleItems: ComputedRef<readonly DtToolbarItem[]>
  overflowItems: ComputedRef<readonly DtToolbarItem[]>
  bindItemRef: (id: string, element: unknown) => void
  measureNow: () => void
}

function readElementWidth(element: HTMLElement | null): number {
  if (element === null) return 0
  const rectWidth = element.getBoundingClientRect().width
  return Math.ceil(rectWidth > 0 ? rectWidth : element.offsetWidth)
}

/** 采样当前可见项的真实像素宽，若有变化则返回 true。 */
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

/** 项删除或文案变动时清理过期宽度缓存，便于下帧重测。 */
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

/** 将最新项列表和缓存宽度转为布局规划输入条目。 */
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

/** 建立 ResizeObserver 并观测所有非空元素。 */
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

/** 监听工具栏自身与前后常驻区宽度，返回实时的可见项与溢出项划分。 */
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
  // ⚠ 非响应式记忆：供下一次布局计算施加迟滞，不反向触发 plan 递归更新
  let lastOverflowIds: ReadonlySet<string> = new Set()
  let observer: ResizeObserver | null = null

  const bindItemRef = (id: string, element: unknown): void => {
    if (element instanceof HTMLElement) itemElements.set(id, element)
    else itemElements.delete(id)
  }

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

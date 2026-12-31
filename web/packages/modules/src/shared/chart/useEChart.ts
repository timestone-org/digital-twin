/** @fileoverview 图表实例挂载、生命周期同步与容器尺寸和主题跟随组合式函数。 */
import type { InteractionEvent } from '@dt/contracts'
import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

import { chartDprOf, dprDrifted, tryCreate } from './chartHost'
import type { ChartHandle, ECOption } from './echarts'
import { useThemeRedraw } from './theme'

/** 图表组合式函数配置项。 */
export interface UseEChartOptions {
  /** 主题级联根元素引用。 */
  rootRef: Ref<HTMLElement | null>
  /** 图表挂载容器元素引用。 */
  chartRef: Ref<HTMLElement | null>
  /** 生成图表配置选项的回调。 */
  build: (full: boolean) => ECOption
  /** 触发全量重绘的配置响应源。 */
  watchConfig: () => unknown
  /** 触发增量刷新的数据响应源。 */
  watchValues: () => unknown
  /** 空态判定函数，为真时清空画布。 */
  isEmpty?: (() => boolean) | undefined
  /** 局部刷新时替换的顶层键列表。 */
  partialMerge?: string[] | undefined
  /** 是否深度监听数据响应源。 */
  valuesDeep?: boolean | undefined
  /** 图元点击联动事件回调。 */
  onItemClick?: ((event: InteractionEvent) => void) | undefined
  /** 从点击参数提取联动值的函数。 */
  itemValueOf?: ((params: unknown) => string) | undefined
}

/**
 * 提取选项对象中已定义的顶层键名。
 * @param option 图表配置选项
 */
function definedKeysOf(option: ECOption): string[] {
  return Object.entries(option)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key)
}

/**
 * 判断新选项是否省略了上次已渲染的局部替换键。
 * @param renderedKeys 已渲染的顶层键集合
 * @param partial 局部替换键列表
 * @param nextKeys 新选项顶层键集合
 */
function omitsRenderedPartialKey(
  renderedKeys: ReadonlySet<string>,
  partial: readonly string[],
  nextKeys: ReadonlySet<string>,
): boolean {
  return partial.some((key) => renderedKeys.has(key) && !nextKeys.has(key))
}

/**
 * 清空图表画布内容。
 * @param chart 图表实例句柄
 */
function clearCanvas(chart: ChartHandle): void {
  if (chart.clear !== undefined) {
    chart.clear()
    return
  }
  chart.setOption({}, { notMerge: true })
}

/**
 * 绘制图表并同步已渲染顶层键集合。
 * @param chart 图表实例句柄
 * @param opts 图表挂载配置
 * @param full 是否全量重绘
 * @param renderedKeys 已渲染的顶层键集合
 */
function paint(
  chart: ChartHandle,
  opts: UseEChartOptions,
  full: boolean,
  renderedKeys: Set<string>,
): void {
  const partial = opts.partialMerge ?? ['series']
  let useFull = full
  let option = opts.build(useFull)
  let nextKeys = new Set(definedKeysOf(option))
  const hasMedia =
    renderedKeys.has('media') ||
    (option as { media?: unknown }).media !== undefined
  if (
    !useFull &&
    (hasMedia || omitsRenderedPartialKey(renderedKeys, partial, nextKeys))
  ) {
    useFull = true
    option = opts.build(true)
    nextKeys = new Set(definedKeysOf(option))
  }
  const update = useFull ? { notMerge: true } : { replaceMerge: partial }
  const still = opts.chartRef.value?.closest('[data-static-frame]')
  chart.setOption(still ? { ...option, animation: false } : option, update)
  if (useFull) renderedKeys.clear()
  for (const key of nextKeys) renderedKeys.add(key)
}

/** 图表点击回调参数结构。 */
interface ChartClickParams {
  name?: unknown
  seriesName?: unknown
  event?: { event?: Event }
}

/**
 * 提取默认点击联动值，优先取类目名其次取系列名。
 * @param raw 点击事件原始参数
 */
function defaultItemValue(raw: unknown): string {
  const params = (raw ?? {}) as ChartClickParams
  if (typeof params.name === 'string' && params.name) return params.name
  return typeof params.seriesName === 'string' ? params.seriesName : ''
}

/**
 * 构造图元点击处理函数，阻止冒泡并上抛联动事件。
 * @param opts 图表挂载配置
 */
function clickHandler(opts: UseEChartOptions): (raw: unknown) => void {
  const valueOf = opts.itemValueOf ?? defaultItemValue
  return (raw: unknown) => {
    const value = valueOf(raw)
    if (!value) return
    ;(raw as ChartClickParams | null)?.event?.event?.stopPropagation()
    opts.onItemClick?.({ event: 'click', value })
  }
}

/**
 * 为新实例绑定交互、渲染首帧并监听容器尺寸变化。
 * @param instance 图表实例句柄
 * @param el 挂载容器元素
 * @param opts 图表挂载配置
 * @param renderedKeys 已渲染的顶层键集合
 * @param onEmpty 空态清理回调
 */
function install(
  instance: ChartHandle,
  el: HTMLElement,
  opts: UseEChartOptions,
  renderedKeys: Set<string>,
  onEmpty: (instance: ChartHandle) => void,
): ResizeObserver {
  if (opts.onItemClick) instance.onClick(clickHandler(opts))
  if (opts.isEmpty?.() === true) onEmpty(instance)
  else paint(instance, opts, true, renderedKeys)
  const observer = new ResizeObserver(() => instance.resize())
  observer.observe(el)
  return observer
}

/**
 * 创建管理图表实例绑定、刷新与释放的控制器。
 * @param opts 图表挂载配置
 * @param hasLoadError 加载错误状态引用
 */
function createBinder(opts: UseEChartOptions, hasLoadError: Ref<boolean>) {
  let chart: ChartHandle | null = null
  let observer: ResizeObserver | null = null
  let boundEl: HTMLElement | null = null
  let failedEl: HTMLElement | null = null
  let builtDpr = 0
  let generation = 0
  const renderedKeys = new Set<string>()
  let cleared = false

  /**
   * 清空指定实例并重置已渲染状态。
   * @param instance 图表实例句柄
   */
  function clearInstance(instance: ChartHandle): void {
    clearCanvas(instance)
    renderedKeys.clear()
    cleared = true
  }

  /**
   * 刷新图表内容并在需要时重建实例。
   * @param full 是否全量刷新
   * @param shouldPaint 无须重建时是否重新绘制
   */
  function refresh(full: boolean, shouldPaint = true): void {
    const drifted = full && boundEl && chart && dprDrifted(boundEl, builtDpr)
    const rebuild = failedEl ?? (drifted ? boundEl : null)
    if (rebuild) void attach(rebuild)
    else if (chart && shouldPaint) {
      if (opts.isEmpty?.() === true) {
        if (!cleared) clearInstance(chart)
        return
      }
      paint(chart, opts, full || cleared, renderedKeys)
      cleared = false
    }
  }

  /**
   * 释放当前图表实例与尺寸监听并重置状态。
   * @param shouldClearError 是否清除加载错误标记
   */
  function release(shouldClearError = true): void {
    generation += 1
    observer?.disconnect()
    observer = null
    chart?.dispose()
    chart = null
    boundEl = null
    failedEl = null
    renderedKeys.clear()
    cleared = false
    if (shouldClearError) hasLoadError.value = false
  }

  /**
   * 在指定容器上异步创建并绑定图表实例。
   * @param el 挂载容器元素
   */
  async function attach(el: HTMLElement): Promise<void> {
    release(false)
    const token = generation
    boundEl = el
    builtDpr = chartDprOf(el)
    const instance = await tryCreate(el, builtDpr)
    const isCurrent = token === generation
    if (isCurrent) hasLoadError.value = instance === null
    if (!isCurrent || instance === null) {
      instance?.dispose()
      if (isCurrent) failedEl = el
      return
    }
    chart = instance
    cleared = false
    observer = install(instance, el, opts, renderedKeys, clearInstance)
  }

  return {
    bind: (el: HTMLElement): void => {
      if (el !== boundEl) void attach(el)
    },
    clear: (): void => {
      if (chart && !cleared) clearInstance(chart)
    },
    isCleared: (): boolean => cleared,
    detach: release,
    refresh,
    get: (): ChartHandle | null => chart,
  }
}

/**
 * 挂载图表并同步容器、配置、数据、空态与主题生命周期。
 * @param opts 图表挂载配置
 */
export function useEChart(opts: UseEChartOptions): {
  getChart: () => ChartHandle | null
  hasLoadError: Readonly<Ref<boolean>>
} {
  const hasLoadError = ref(false)
  const binder = createBinder(opts, hasLoadError)

  onMounted(() => {
    if (opts.chartRef.value) binder.bind(opts.chartRef.value)
  })
  watch(opts.chartRef, (el) => {
    if (el) binder.bind(el)
    else binder.detach()
  })
  watch(opts.watchConfig, () => binder.refresh(true), { deep: true })
  watch(opts.watchValues, () => binder.refresh(false), {
    deep: opts.valuesDeep ?? true,
  })
  if (opts.isEmpty) {
    watch(opts.isEmpty, (empty) => {
      if (empty) binder.clear()
      else if (binder.isCleared()) binder.refresh(true)
    })
  }
  useThemeRedraw(
    opts.rootRef,
    () => binder.refresh(true),
    () => binder.refresh(true, false),
  )
  onBeforeUnmount(binder.detach)

  return { getChart: binder.get, hasLoadError }
}

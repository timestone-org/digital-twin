/**
 * @fileoverview 图表挂载的唯一样板：建实例 → 首帧 → 尺寸/换肤跟随 → 释放，
 * 并把舞台缩放折进画布的位图分辨率。族组件因此只剩 props、空态口径与一个 build 闭包。
 * 容器不要求常驻：挂 v-if 或被 :key 置换时，元素出现即（重）建、消失即释放。
 */
import type { InteractionEvent } from '@dt/contracts'
import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

import { chartDprOf, dprDrifted, tryCreate } from './chartHost'
import type { ChartHandle, ECOption } from './echarts'
import { useThemeRedraw } from './theme'

export interface UseEChartOptions {
  /** 读主题的级联根，同时是换肤侦测的起点。 */
  rootRef: Ref<HTMLElement | null>
  /** 实例挂载点。 */
  chartRef: Ref<HTMLElement | null>
  /** 出 option；`full` 透传给各族，多数族忽略它、始终整构建。 */
  build: (full: boolean) => ECOption
  /** 触发全量重建的响应式源，通常 `() => props.config`。 */
  watchConfig: () => unknown
  /** 触发部分刷新的响应式源，通常 `() => props.values`。 */
  watchValues: () => unknown
  // ⚠ 这五项显式收 undefined：它们都是从壳的 props 原样透传下来的，
  // `exactOptionalPropertyTypes` 下不写 `| undefined` 就没法直接转手
  /** 空态判定；为真时清空画布，恢复非空时全量重绘。 */
  isEmpty?: (() => boolean) | undefined
  /** 值变时替换哪些键；缺省只换 series。 */
  partialMerge?: string[] | undefined
  /** 值 watch 的 deep 开关；`watchValues` 返回签名串做短路时须给 false。 */
  valuesDeep?: boolean | undefined
  /** 图元点击上抛联动事件；不传 = 不注册，点击行为完全不变。 */
  onItemClick?: ((event: InteractionEvent) => void) | undefined
  /** 点击取值口径；缺省「类目名，退回系列名」。 */
  itemValueOf?: ((params: unknown) => string) | undefined
}

/** 取出 option 中实际定义的顶层键（不含显式 undefined）。 */
function definedKeysOf(option: ECOption): string[] {
  return Object.entries(option)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key)
}

/** 局部替换时若上次已画过的 `partialMerge` 顶层键本次被省略，需退回全量重建清掉旧组件。 */
function omitsRenderedPartialKey(
  renderedKeys: ReadonlySet<string>,
  partial: readonly string[],
  nextKeys: ReadonlySet<string>,
): boolean {
  return partial.some((key) => renderedKeys.has(key) && !nextKeys.has(key))
}

/** 清空画布；测试替身未实现 `clear` 时退回空 option 全量替换。 */
function clearCanvas(chart: ChartHandle): void {
  if (chart.clear !== undefined) {
    chart.clear()
    return
  }
  chart.setOption({}, { notMerge: true })
}

/** 画一帧：全量重建，或只换族指定的那几个键。 */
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

/** echarts 点击回调里我们要用的几样东西（zrender 事件裹着原生事件）。 */
interface ChartClickParams {
  name?: unknown
  seriesName?: unknown
  event?: { event?: Event }
}

/** 缺省取值：类目名优先，退回系列名；都没有则空串 = 不上抛。 */
function defaultItemValue(raw: unknown): string {
  const params = (raw ?? {}) as ChartClickParams
  if (typeof params.name === 'string' && params.name) return params.name
  return typeof params.seriesName === 'string' ? params.seriesName : ''
}

function clickHandler(opts: UseEChartOptions): (raw: unknown) => void {
  const valueOf = opts.itemValueOf ?? defaultItemValue
  return (raw: unknown) => {
    const value = valueOf(raw)
    if (!value) return
    // ⚠ 吞掉这次点击的原生冒泡：外层 host 可能开着「整块可点」，不吞就同一次
    // 点击上抛两次，toggle 类动作当场自我抵消。
    ;(raw as ChartClickParams | null)?.event?.event?.stopPropagation()
    opts.onItemClick?.({ event: 'click', value })
  }
}

/**
 * 给新建的实例接上点击、画首帧全量，并跟着容器尺寸重排。
 * @param instance 刚建好的实例
 * @param el 承载画布的元素
 * @param opts 构建器与点击回调
 */
function install(
  instance: ChartHandle,
  el: HTMLElement,
  opts: UseEChartOptions,
  renderedKeys: Set<string>,
  onEmpty: (instance: ChartHandle) => void,
): ResizeObserver {
  // 事件必须每次重建都重新注册：实例是 dispose 后新建的，监听不会跟着活过来
  if (opts.onItemClick) instance.onClick(clickHandler(opts))
  if (opts.isEmpty?.() === true) onEmpty(instance)
  else paint(instance, opts, true, renderedKeys)
  const observer = new ResizeObserver(() => instance.resize())
  observer.observe(el)
  return observer
}

/** 实例与观察者的持有者，不碰 Vue 生命周期。 */
function createBinder(opts: UseEChartOptions, hasLoadError: Ref<boolean>) {
  let chart: ChartHandle | null = null
  let observer: ResizeObserver | null = null
  let boundEl: HTMLElement | null = null
  // 建实例失败的那个容器；下一帧刷新时在它上面重试，不让图区永久空白
  let failedEl: HTMLElement | null = null
  // 当前这个实例是按哪个分辨率倍率建的；echarts 只在 init 时读它，比值变了只能重建
  let builtDpr = 0
  // 建实例要 await 动态 import；期间容器换了或已卸载，回来的实例必须当场扔掉
  let generation = 0
  // 记录当前画布上已绘制的顶层键，供局部刷新识别被省略的退化键
  const renderedKeys = new Set<string>()
  let cleared = false

  function clearInstance(instance: ChartHandle): void {
    clearCanvas(instance)
    renderedKeys.clear()
    cleared = true
  }

  /** 全量刷新与布局变化复查位图倍率。 */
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

  async function attach(el: HTMLElement): Promise<void> {
    release(false)
    const token = generation
    boundEl = el
    builtDpr = chartDprOf(el)
    const instance = await tryCreate(el, builtDpr)
    // 期间被换掉的实例当场扔掉；建失败的容器记下来，下一帧刷新重试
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
 * 挂载图表并接线全部生命周期。
 * @param opts 容器、构建器与刷新源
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
  // 挂载时容器缺席（「无数据不渲染图区」）若不补这道 watch，实例永不初始化，
  // 之后 config/values 再怎么变都是静默 no-op。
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
  // 换肤必须整图重算：只换 series 改不掉轴、图例与提示框的颜色。
  useThemeRedraw(
    opts.rootRef,
    () => binder.refresh(true),
    () => binder.refresh(true, false),
  )
  onBeforeUnmount(binder.detach)

  return { getChart: binder.get, hasLoadError }
}

/** @fileoverview 管理观察节点的挂载、可用结果来源匹配与可见结果按需加载。 */
import type { ModelingObservationKind } from '@dt/contracts'
import { useToast } from '@dt/ui'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { ComputedRef, ShallowRef } from 'vue'
import type { CanvasHandle } from './useCanvasActions'
import type { useCanvasPage } from './useCanvasPage'
import { observationSources, OBSERVER_LIMIT_MESSAGE } from './observerCatalog'
import {
  computationShape,
  observerPosition,
  matchingObservationCheck,
  staleNodeIdsOf,
} from './observerInputs'

import { useObserverPalette } from './useObserverPalette'
import type { ObserverTarget } from './useObserverPalette'

/** 画布页编排状态类型。 */
type Page = ReturnType<typeof useCanvasPage>

/** 当前编辑中的观察目标引用类型。 */
type Target = ShallowRef<ObserverTarget | null>

/**
 * 计算观察节点对应的当前校验结果、允许来源与过期状态。
 * @param page 画布页编排状态
 */
function useObserverRun(page: Page) {
  const graph = page.graph.graph
  const shape = computed(() => computationShape(graph.value))
  const currentCheck = computed(() => {
    const checked = page.doc.checked.value
    if (!checked) return undefined
    if (checked.graph === graph.value) return checked.result
    if (computationShape(checked.graph) !== shape.value) return undefined
    return matchingObservationCheck(checked, graph.value)
  })
  const run = page.runner.run
  const isStale = computed(() => {
    if (!run.value || page.isReplaying.value) return false
    const saved = page.doc.pipeline.value
    const savedKey =
      saved && computationShape(saved.graph) === shape.value
        ? saved.computation_key
        : undefined
    const key = currentCheck.value?.computation_key || savedKey
    return key && run.value.computation_key
      ? key !== run.value.computation_key
      : shape.value !== computationShape(run.value.graph)
  })
  const staleNodeIds = computed<ReadonlySet<string>>(() =>
    isStale.value ? staleNodeIdsOf(graph.value, run.value?.graph) : new Set(),
  )
  const sources = computed(() => observationSources(currentCheck.value))
  return { currentCheck, sources, isStale, staleNodeIds }
}
/**
 * 按观察节点可见性按需加载上游运行结果摘要。
 * @param page 画布页编排状态
 * @param target 当前编辑中的观察目标引用
 * @param isStale 当前运行结果是否已过期
 */
function useVisibleResults(
  page: Page,
  target: Target,
  isStale: ComputedRef<boolean>,
) {
  const graph = page.graph.graph
  const run = page.runner.run
  const visible = ref(new Set<string>())
  let disposed = false
  const fetching = new Set<string>()
  const pending = computed(() => {
    const wanted = (graph.value.observations ?? [])
      .filter((o) => visible.value.has(o.id))
      .map((o) => o.source_node)
    if (target.value) wanted.unshift(target.value.node)
    return [...new Set(wanted)].filter(
      (id) =>
        page.runtime.value.get(id)?.hasResult &&
        !page.runner.previews.value.has(id) &&
        !page.runner.previewErrors.value.has(id),
    )
  })
  /**
   * 按批次读取当前可见且尚未加载的来源结果摘要。
   * @param tried 已尝试读取的来源节点集合
   */
  async function readVisible(tried = new Set<string>()): Promise<void> {
    const runId = run.value?.id
    if (disposed || !runId || isStale.value) return
    const batch = pending.value
      .filter((id) => !fetching.has(runId + id) && !tried.has(id))
      .slice(0, Math.max(0, 4 - fetching.size))
    if (!batch.length) return
    for (const id of batch) {
      fetching.add(runId + id)
      tried.add(id)
    }
    await Promise.all(batch.map((id) => page.runner.loadPreview(id, true)))
    for (const id of batch) fetching.delete(runId + id)
    if (pending.value.some((id) => !tried.has(id))) void readVisible(tried)
  }
  watch([pending, isStale, () => run.value?.id], () => void readVisible(), {
    flush: 'post',
  })
  onBeforeUnmount(() => {
    disposed = true
  })
  /**
   * 更新指定观察节点的可见状态。
   * @param id 观察节点标识
   * @param shown 是否处于可见区域
   */
  function visibility(id: string, shown: boolean): void {
    if (shown) visible.value.add(id)
    else visible.value.delete(id)
  }
  return visibility
}

/**
 * 解析当前观察目标关联的来源节点、算子定义与既有观察节点。
 * @param page 画布页编排状态
 * @param target 当前编辑中的观察目标引用
 */
function useObserverTarget(page: Page, target: Target) {
  const graph = page.graph.graph
  const source = computed(() =>
    graph.value.nodes.find((node) => node.id === target.value?.node),
  )
  const spec = computed(
    () => source.value && page.operatorMap.value.get(source.value.operator),
  )
  const existing = computed(() =>
    graph.value.observations?.find(
      (item) => item.id === target.value?.existing,
    ),
  )
  return { source, spec, existing }
}

/**
 * 构造新增或更新观察节点的写入回调。
 * @param page 画布页编排状态
 * @param canvas 获取当前画布句柄的函数
 * @param isReadonly 判断当前是否只读的函数
 * @param target 当前编辑中的观察目标引用
 * @param context 观察目标与来源校验上下文
 */
function writer(
  page: Page,
  canvas: () => CanvasHandle | null,
  isReadonly: () => boolean,
  target: Target,
  context: ReturnType<typeof useObserverTarget> &
    ReturnType<typeof useObserverRun>,
) {
  const { source, existing, sources } = context
  const toast = useToast()
  /**
   * 确定观察节点在画布上的目标坐标。
   * @param node 来源算子节点
   */
  function positionFor(node: NonNullable<typeof source.value>) {
    return (
      existing.value?.position ??
      target.value?.position ??
      observerPosition(node.id, canvas()?.rects() ?? [], node.position)
    )
  }
  return function apply(
    port: string,
    kind: ModelingObservationKind,
    columns: string[],
  ): void {
    const requested = target.value
    if (requested?.kind && (requested.kind !== kind || requested.port !== port))
      return
    const node = source.value
    if (!node || isReadonly() || !sources.value.permits(node.id, port, kind))
      return
    const id = page.graph.setObservation(
      {
        kind,
        columns,
        source_node: node.id,
        source_port: port,
        position: positionFor(node),
      },
      existing.value?.id,
    )
    if (!id) {
      toast.warning(OBSERVER_LIMIT_MESSAGE)
      return
    }
    page.selection.select({ kind: 'node', id })
    target.value = null
  }
}

/**
 * 管理画布中观察节点的创建、编辑、来源匹配与可见结果读取。
 * @param page 画布页编排状态
 * @param canvas 获取当前画布句柄的函数
 * @param isReadonly 判断当前是否只读的函数
 */
export function useCanvasObservers(
  page: Page,
  canvas: () => CanvasHandle | null,
  isReadonly: () => boolean,
) {
  const target = shallowRef<ObserverTarget | null>(null)
  const graph = page.graph.graph
  const run = useObserverRun(page)
  const palette = useObserverPalette(page, target, run.sources, isReadonly)
  const context = useObserverTarget(page, target)
  const visibility = useVisibleResults(page, target, run.isStale)
  const apply = writer(page, canvas, isReadonly, target, { ...context, ...run })
  /**
   * 打开指定来源节点与输出端口的观察配置面板。
   * @param node 来源节点标识
   * @param port 来源输出端口名
   * @param observationId 待编辑的既有观察节点标识
   */
  function open(node: string, port: string, observationId?: string): void {
    if (isReadonly()) return
    target.value = { node, port, existing: observationId }
    if (!run.currentCheck.value) void page.doc.validate(graph.value)
  }
  watch([() => page.doc.pipeline.value?.id, isReadonly], () => {
    target.value = null
  })
  return { target, ...context, ...run, ...palette, visibility, open, apply }
}

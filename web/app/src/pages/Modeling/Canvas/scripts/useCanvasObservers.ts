/** @fileoverview 观察节点的挂载、结果来源匹配与有界按需读取。 */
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

type Page = ReturnType<typeof useCanvasPage>
type Target = ShallowRef<ObserverTarget | null>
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
    // 在途的预取由同一结果缓存驱动下一次读取。
    if (pending.value.some((id) => !tried.has(id))) void readVisible(tried)
  }
  watch([pending, isStale, () => run.value?.id], () => void readVisible(), {
    flush: 'post',
  })
  onBeforeUnmount(() => {
    disposed = true
  })
  function visibility(id: string, shown: boolean): void {
    if (shown) visible.value.add(id)
    else visible.value.delete(id)
  }
  return visibility
}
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

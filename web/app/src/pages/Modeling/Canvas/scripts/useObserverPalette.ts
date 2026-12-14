/** @fileoverview 从图型反查当前工作流的兼容输出，选择完成前只保留临时挂载意图。 */
import type { ModelingObservationKind } from '@dt/contracts'
import { computed, watch } from 'vue'
import type { ComputedRef, ShallowRef } from 'vue'
import type { CanvasPoint } from './useCanvasViewport'
import type { useCanvasPage } from './useCanvasPage'
import type { ObservationSources } from './observerCatalog'

export interface ObserverTarget {
  node: string
  port: string
  existing?: string | undefined
  preferredNode?: string | undefined
  kind?: ModelingObservationKind
  position?: CanvasPoint
}

interface SourceOption {
  node: string
  port: string
  label: string
  value: string
}

export interface PaletteChoice {
  kind: ModelingObservationKind
  options: SourceOption[]
  value: string
  hint: string
}

type Page = ReturnType<typeof useCanvasPage>
function sourceOptions(
  page: Page,
  sources: ObservationSources,
  kind: ModelingObservationKind,
): SourceOption[] {
  const nodes = page.graph.graph.value.nodes
  const names = nodes.map(
    (n) =>
      n.alias || page.operatorMap.value.get(n.operator)?.name || n.operator,
  )
  return nodes.flatMap((node, index) => {
    const spec = page.operatorMap.value.get(node.operator)
    const name = names[index] ?? node.operator
    const label =
      names.indexOf(name) === names.lastIndexOf(name)
        ? name
        : name + '（' + node.id + '）'
    return sources.portsFor(node.id, kind).map((port) => ({
      node: node.id,
      port,
      value: JSON.stringify([node.id, port]),
      label:
        label +
        ' › ' +
        (spec?.outputs.find((out) => out.name === port)?.label || port),
    }))
  })
}

function preferred(
  options: SourceOption[],
  target: ObserverTarget,
): SourceOption | undefined {
  if (target.port)
    return options.find((o) => o.node === target.node && o.port === target.port)
  const matches = options.filter(
    (option) => option.node === (target.node || target.preferredNode),
  )
  const candidates = target.node || matches.length ? matches : options
  return candidates.length === 1 ? candidates[0] : undefined
}

function hintFor(
  sources: ObservationSources,
  empty: boolean,
  failed: boolean,
  options: SourceOption[],
): string {
  if (empty)
    return '画布中暂无算子。请先添加可提供所需输出的算子，再创建观察节点。'
  if (sources.status === 'unchecked')
    return failed ? '挂载条件读取失败，请关闭后重试。' : '正在核对挂载条件…'
  if (sources.status === 'unreported') return '当前平台未返回可视化端口清单。'
  return options.length ? '' : '当前工作流没有兼容的输出口。'
}

function paletteChoice(
  page: Page,
  target: ObserverTarget | null,
  sources: ObservationSources,
  failed: boolean,
): PaletteChoice | undefined {
  if (!target?.kind) return undefined
  const options = sourceOptions(page, sources, target.kind)
  const choice = preferred(options, target)
  const hint = hintFor(
    sources,
    !page.graph.graph.value.nodes.length,
    failed,
    options,
  )
  const mismatch =
    target.port && !choice && options.length
      ? '当前输出端口不支持所选图表类型，请选择其他来源。'
      : ''
  return {
    kind: target.kind,
    options,
    value: choice?.value ?? '',
    hint: hint || mismatch,
  }
}

function validateSources(page: Page, sources: ObservationSources): void {
  if (sources.status !== 'unchecked' || !page.graph.graph.value.nodes.length)
    return
  page.stopChecking()
  void page.doc.validate(page.graph.graph.value)
}

export function useObserverPalette(
  page: Page,
  target: ShallowRef<ObserverTarget | null>,
  sources: ComputedRef<ObservationSources>,
  isReadonly: () => boolean,
) {
  const palette = computed(() =>
    paletteChoice(
      page,
      target.value,
      sources.value,
      page.doc.failedCheckGraph.value === page.graph.graph.value,
    ),
  )
  function selectSource(value: string): void {
    const request = target.value
    const choice = palette.value?.options.find(
      (option) => option.value === value,
    )
    if (!request?.kind || !choice || isReadonly()) return
    if (request.node !== choice.node || request.port !== choice.port)
      target.value = { ...request, node: choice.node, port: choice.port }
  }
  watch(
    () => palette.value?.value,
    (value) => {
      if (value) selectSource(value)
    },
    { flush: 'sync' },
  )
  function fromPalette(
    kind: ModelingObservationKind,
    at?: CanvasPoint,
    node?: string,
    port?: string,
  ): void {
    if (isReadonly()) return
    const selected = page.selection.selectedNodeIds.value
    const request: ObserverTarget = {
      node: node ?? '',
      port: port ?? '',
      kind,
      preferredNode: !at && selected.length === 1 ? selected[0] : undefined,
    }
    if (at && !node) request.position = at
    target.value = request
    validateSources(page, sources.value)
  }
  return { palette, fromPalette, selectSource }
}

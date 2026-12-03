/** @fileoverview 从图型反查当前工作流的兼容输出，选择完成前只保留临时挂载意图。 */
import type { ModelingGraphCheck, ModelingObservationKind } from '@dt/contracts'
import { computed, watch } from 'vue'
import type { ComputedRef, ShallowRef } from 'vue'
import type { CanvasPoint } from './useCanvasViewport'
import type { useCanvasPage } from './useCanvasPage'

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
type CurrentCheck = ComputedRef<ModelingGraphCheck | undefined>

function sourcesFor(
  page: Page,
  check: ModelingGraphCheck | undefined,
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
    return Object.entries(check?.observation_kinds?.[node.id] ?? {})
      .filter(([, kinds]) => kinds.includes(kind))
      .map(([port]) => ({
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
  current: ModelingGraphCheck | undefined,
  empty: boolean,
  failed: boolean,
  options: SourceOption[],
): string {
  if (empty) return '画布上还没有算子。先添加能提供所需输出的算子，再来挂图。'
  if (failed && !current) return '挂载条件读取失败，请关闭后重试。'
  if (!current) return '正在核对挂载条件…'
  if (!current.observation_kinds) return '当前平台未返回可视化端口清单。'
  return options.length ? '' : '当前工作流没有兼容的输出口。'
}

function paletteChoice(
  page: Page,
  target: ObserverTarget | null,
  current: ModelingGraphCheck | undefined,
  failed: boolean,
): PaletteChoice | undefined {
  if (!target?.kind) return undefined
  const options = sourcesFor(page, current, target.kind)
  const choice = preferred(options, target)
  const hint = hintFor(
    current,
    !page.graph.graph.value.nodes.length,
    failed,
    options,
  )
  const mismatch =
    target.port && !choice && options.length
      ? '这个输出口不支持所选图型，请选择其他来源。'
      : ''
  return {
    kind: target.kind,
    options,
    value: choice?.value ?? '',
    hint: hint || mismatch,
  }
}

function validateSources(page: Page, current: CurrentCheck): void {
  if (current.value || !page.graph.graph.value.nodes.length) return
  page.stopChecking()
  void page.doc.validate(page.graph.graph.value)
}

export function useObserverPalette(
  page: Page,
  target: ShallowRef<ObserverTarget | null>,
  current: CurrentCheck,
  isReadonly: () => boolean,
) {
  const palette = computed(() =>
    paletteChoice(
      page,
      target.value,
      current.value,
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
    validateSources(page, current)
  }
  return { palette, fromPalette, selectSource }
}

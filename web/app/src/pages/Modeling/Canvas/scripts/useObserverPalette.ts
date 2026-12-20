/** @fileoverview 从图型反查当前工作流的兼容输出，选择完成前只保留临时挂载意图。 */
import type { ModelingObservationKind } from '@dt/contracts'
import { computed, watch } from 'vue'
import type { ComputedRef, ShallowRef } from 'vue'
import type { CanvasPoint } from './useCanvasViewport'
import type { useCanvasPage } from './useCanvasPage'
import type { ObservationSources } from './observerCatalog'

/** 观察节点创建或重绑时的临时挂载目标。 */
export interface ObserverTarget {
  node: string
  port: string
  existing?: string | undefined
  preferredNode?: string | undefined
  kind?: ModelingObservationKind
  position?: CanvasPoint
}

/** 可挂载观察图表的输出端口选项。 */
interface SourceOption {
  node: string
  port: string
  label: string
  value: string
}

/** 观察面板中用于选择兼容来源的界面状态。 */
export interface PaletteChoice {
  kind: ModelingObservationKind
  options: SourceOption[]
  value: string
  hint: string
}

/** 画布页面组合式函数的返回类型。 */
type Page = ReturnType<typeof useCanvasPage>
/**
 * 列出当前工作流中与指定图表类型兼容的输出端口选项。
 * @param page 画布页面状态
 * @param sources 观察来源核对结果
 * @param kind 目标观察图表类型
 */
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

/**
 * 根据目标上下文确定应默认选中的来源选项。
 * @param options 兼容的输出端口选项列表
 * @param target 当前观察挂载目标
 */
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

/**
 * 生成观察来源面板的引导或异常提示文案。
 * @param sources 观察来源核对结果
 * @param empty 画布是否为空
 * @param failed 核对请求是否失败
 * @param options 兼容的输出端口选项列表
 */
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

/**
 * 构建当前观察面板的来源选项、默认值与提示文案。
 * @param page 画布页面状态
 * @param target 当前观察挂载目标
 * @param sources 观察来源核对结果
 * @param failed 核对请求是否失败
 */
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

/**
 * 在来源状态尚未核对且画布非空时触发工作流校验。
 * @param page 画布页面状态
 * @param sources 观察来源核对结果
 */
function validateSources(page: Page, sources: ObservationSources): void {
  if (sources.status !== 'unchecked' || !page.graph.graph.value.nodes.length)
    return
  page.stopChecking()
  void page.doc.validate(page.graph.graph.value)
}

/**
 * 管理从算子面板或图表入口添加观察节点时的来源选择状态。
 * @param page 画布页面状态
 * @param target 当前观察挂载目标引用
 * @param sources 观察来源核对结果引用
 * @param isReadonly 判断画布是否处于只读状态的函数
 */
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
  /**
   * 选中指定编码值对应的输出端口作为挂载来源。
   * @param value 来源选项编码值
   */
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
  /**
   * 从图表入口发起观察节点挂载意图并按需核对可用来源。
   * @param kind 目标观察图表类型
   * @param at 画布投放位置
   * @param node 预选来源节点标识
   * @param port 预选来源端口名称
   */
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

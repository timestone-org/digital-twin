/** @fileoverview 管理画布参数面板的当前节点、表单字段定义与台账列候选数据。 */
import type {
  ModelingGraph,
  ModelingGraphNode,
  ModelingNodeRun,
  ModelingOperator,
} from '@dt/contracts'
import type { ComputedRef, Ref } from 'vue'
import { computed, ref, watch } from 'vue'

import type { FormOptions } from './schemaForm'
import { fieldsOf } from './schemaForm'
import {
  mergeColumnOptions,
  observedColumnsFor,
  sourceTablesFor,
} from './upstream'
import { useLedgerOptions } from './useLedgerOptions'
import { useConfigDraft } from './useConfigDraft'
import { changeBdmConfig } from './bdmConfig'
import { changeEnergyConfig } from './energyRuleForm'

/** 按算子标识索引的算子定义映射。 */
type Operators = ReadonlyMap<string, ModelingOperator>
/** 台账下拉选项数据源控制器类型。 */
type Ledger = ReturnType<typeof useLedgerOptions>

/** 参数面板所需的外部依赖集合。 */
export interface ConfigPanelDeps {
  graph: Ref<ModelingGraph>
  operators: ComputedRef<Operators>
  knownColumns: Ref<Readonly<Record<string, string[] | null>>>
  previews?: Ref<ReadonlyMap<string, ModelingNodeRun>> | undefined
  setConfig: (nodeId: string, config: Record<string, unknown>) => void
  canViewLedger: () => boolean
}

/**
 * 生成列候选为空时的提示文案。
 * @param tables 上游关联的台账编码列表
 * @param hasColumns 是否存在可用列候选
 * @param isNarrowed 列候选是否经过上游范围收窄
 */
function noteFor(
  tables: readonly string[],
  hasColumns: boolean,
  isNarrowed: boolean,
): string {
  if (hasColumns) return ''
  if (tables.length === 0) return '先在上游的取数算子里配置数据源'
  if (isNarrowed) return '上游筛选后无可用列，请检查取数范围。'
  return '当前台账未配置列，或当前账号没有查看权限。'
}

/**
 * 计算指定节点可用的列候选列表及空状态说明。
 * @param deps 参数面板依赖项
 * @param ledger 台账下拉数据源
 * @param nodeId 目标节点标识或空值
 */
function columnsFor(
  deps: ConfigPanelDeps,
  ledger: Ledger,
  nodeId: string | null,
): { columns: readonly { key: string; name: string }[]; note: string } {
  const codes = sourceTablesFor(deps.graph.value, deps.operators.value, nodeId)
  const all = codes.flatMap((code) => [...ledger.columnsOf(code)])
  const observed = observedColumnsFor(
    deps.graph.value,
    deps.previews?.value,
    nodeId,
  )
  const known =
    nodeId === null ? null : (deps.knownColumns.value[nodeId] ?? null)
  const lookup = mergeColumnOptions(all, observed)
  const columns =
    known === null
      ? mergeColumnOptions(observed, all)
      : known.map(
          (key) =>
            lookup.find((item) => item.key === key) ?? { key, name: key },
        )
  return {
    columns,
    note: noteFor(codes, columns.length > 0, known !== null && all.length > 0),
  }
}

/**
 * 读取启动筛选节点上游关联的房间标识。
 * @param graph 当前建模图
 * @param node 当前打开的节点或空值
 */
function filterRoomOf(
  graph: ModelingGraph,
  node: ModelingGraphNode | null,
): string | undefined {
  if (node?.operator !== 'hvac_startup_filter') return undefined
  const parent = graph.edges.find((edge) => edge.to_node === node.id)?.from_node
  const room = graph.nodes.find((item) => item.id === parent)?.config['room_id']
  return typeof room === 'string' ? room : undefined
}

/**
 * 构建当前节点、算子定义、表单字段与下拉选项的派生视图。
 * @param deps 参数面板依赖项
 * @param nodeId 当前打开节点的标识引用
 * @param ledger 台账下拉数据源
 */
function viewsOf(
  deps: ConfigPanelDeps,
  nodeId: Ref<string | null>,
  ledger: Ledger,
) {
  const node = computed<ModelingGraphNode | null>(
    () =>
      deps.graph.value.nodes.find((item) => item.id === nodeId.value) ?? null,
  )
  const spec = computed(() =>
    node.value === null
      ? undefined
      : deps.operators.value.get(node.value.operator),
  )
  return {
    node,
    spec,
    fields: computed(() =>
      spec.value === undefined ? [] : fieldsOf(spec.value.config_schema),
    ),
    options: computed<FormOptions & { upstreamRoomId: string | undefined }>(
      () => {
        const picked = columnsFor(deps, ledger, nodeId.value)
        return {
          upstreamRoomId: filterRoomOf(deps.graph.value, node.value),
          tables: ledger.tables.value,
          tablesState: ledger.state.value,
          tablesNote: ledger.note.value,
          columns: picked.columns,
          columnsNote: picked.note,
        }
      },
    ),
  }
}

/**
 * 管理画布参数面板的节点选择、字段选项加载与配置变更写入。
 * @param deps 参数面板依赖项
 */
export function useConfigPanel(deps: ConfigPanelDeps) {
  const nodeId = ref<string | null>(null)
  const ledger = useLedgerOptions({ canView: deps.canViewLedger })
  const views = viewsOf(deps, nodeId, ledger)
  const drafts = useConfigDraft(nodeId)
  watch(views.node, (node) => {
    if (node === null && nodeId.value !== null) drafts.discard()
  })

  watch(
    () => sourceTablesFor(deps.graph.value, deps.operators.value, nodeId.value),
    (codes) => {
      for (const code of codes) void ledger.loadColumns(code)
    },
    { immediate: true },
  )

  return {
    ...views,
    nodeId,
    ...drafts,
    loadTables: ledger.loadTables,
    setValue: (key: string, value: unknown) => {
      const current = views.node.value
      if (current === null) return
      if (
        (current.operator === 'hvac_startup_source' ||
          current.operator === 'hvac_shutdown_source') &&
        key === 'room_id' &&
        value !== current.config['room_id']
      ) {
        deps.setConfig(current.id, {
          ...current.config,
          room_id: value,
          serial: null,
        })
        return
      }
      const config =
        current.operator === 'bdm_source'
          ? changeBdmConfig(current.config, key, value)
          : current.operator === 'energy_rules'
            ? changeEnergyConfig(current.config, key, value)
            : { ...current.config, [key]: value }
      deps.setConfig(current.id, config)
    },
  }
}

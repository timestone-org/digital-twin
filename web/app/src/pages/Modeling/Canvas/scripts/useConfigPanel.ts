/**
 * @fileoverview 参数面板那一摊：开着哪个节点、它的 schema 摊成什么字段、
 * 台账与列的候选从哪来。
 *
 * ⚠ 列候选**由后端算**（`:validate` 回执里的 `known_columns`）。前端只负责给
 * 每个列 key 配上台账里的显示名，不许自己再推一份：两份口径各自自洽而真跑起来
 * 对不上，加进会造列的算子之后更是整条错（docs/MODELING_PLATFORM_DESIGN.md D2）。
 * ⚠ 台账清单仍然要按**上游那条支路**上的取数节点去拉：一条流水线接两张台账时，
 * 另一支的列名不该被列进来。
 */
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

type Operators = ReadonlyMap<string, ModelingOperator>
type Ledger = ReturnType<typeof useLedgerOptions>

export interface ConfigPanelDeps {
  graph: Ref<ModelingGraph>
  operators: ComputedRef<Operators>
  /** 后端算好的逐节点列候选；`null` = 推不出来，不收窄。 */
  knownColumns: Ref<Readonly<Record<string, string[] | null>>>
  /** 最近一次运行的节点预览；静态列推导为空时用于兜底发现动态派生列。 */
  previews?: Ref<ReadonlyMap<string, ModelingNodeRun>> | undefined
  /** 改一个节点的参数。 */
  setConfig: (nodeId: string, config: Record<string, unknown>) => void
  /** 当前账号有没有 `dataset:view`——没有就不去拉台账清单。 */
  canViewLedger: () => boolean
}

/** 列候选列不出东西时该说哪一句。 */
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
 * 当前这个节点该看哪些列。
 *
 * ⚠ 后端给的是**列 key 与顺序**，台账那边给的是显示名：按后端那份的顺序摆，
 * 名字对不上的（管线自己造出来的派生列）就拿 key 当名字，不能把它丢掉。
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

function filterRoomOf(
  graph: ModelingGraph,
  node: ModelingGraphNode | null,
): string | undefined {
  if (node?.operator !== 'hvac_startup_filter') return undefined
  const parent = graph.edges.find((edge) => edge.to_node === node.id)?.from_node
  const room = graph.nodes.find((item) => item.id === parent)?.config['room_id']
  return typeof room === 'string' ? room : undefined
}

/** 当前开着的那个节点、它的算子与摊平后的字段表。 */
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

export function useConfigPanel(deps: ConfigPanelDeps) {
  const nodeId = ref<string | null>(null)
  const ledger = useLedgerOptions({ canView: deps.canViewLedger })
  const views = viewsOf(deps, nodeId, ledger)
  const drafts = useConfigDraft(nodeId)
  watch(views.node, (node) => {
    if (node === null && nodeId.value !== null) drafts.discard()
  })

  // 上游选了哪张台账一变，就把那张台账的列拉回来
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

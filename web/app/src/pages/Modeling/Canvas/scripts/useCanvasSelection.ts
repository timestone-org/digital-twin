/** @fileoverview 管理画布节点与连线的单选、加选、框选及有效集合收敛。 */
import { computed, ref } from 'vue'

/** 画布中可被选中的目标对象描述。 */
export interface Selectable {
  kind: 'node' | 'edge'
  id: string
}

/**
 * 仅在目标类型匹配时返回包含其标识的单元素集合。
 * @param target 选中目标对象或空值
 * @param kind 需要匹配的目标类型
 */
function onlyOf(
  target: Selectable | null,
  kind: Selectable['kind'],
): ReadonlySet<string> {
  return new Set(target?.kind === kind ? [target.id] : [])
}

/**
 * 过滤集合，仅保留仍存在于有效列表中的标识。
 * @param current 当前选中标识集合
 * @param live 现存有效标识列表
 */
function keepAlive(
  current: ReadonlySet<string>,
  live: readonly string[],
): ReadonlySet<string> {
  const alive = new Set(live)
  return new Set([...current].filter((id) => alive.has(id)))
}

/** 提供画布节点与连线的选中状态与操作方法。 */
export function useCanvasSelection() {
  const nodeIds = ref<ReadonlySet<string>>(new Set())
  const edgeIds = ref<ReadonlySet<string>>(new Set())

  const hasSelection = computed(
    () => nodeIds.value.size > 0 || edgeIds.value.size > 0,
  )
  const selectedNodeIds = computed(() => [...nodeIds.value])
  const selectedEdgeIds = computed(() => [...edgeIds.value])

  /**
   * 仅选中指定目标并清空其他选中项。
   * @param target 目标对象，传 null 时清空全部选中
   */
  function select(target: Selectable | null): void {
    nodeIds.value = onlyOf(target, 'node')
    edgeIds.value = onlyOf(target, 'edge')
  }

  /**
   * 切换指定目标的选中状态。
   * @param target 待加选或取消选中的目标对象
   */
  function toggle(target: Selectable): void {
    const bucket = target.kind === 'node' ? nodeIds : edgeIds
    const next = new Set(bucket.value)
    if (!next.delete(target.id)) next.add(target.id)
    bucket.value = next
  }

  /**
   * 用指定节点标识列表替换当前节点选中集并清空边选中集。
   * @param ids 需要选中的节点标识列表
   */
  function selectNodes(ids: readonly string[]): void {
    nodeIds.value = new Set(ids)
    edgeIds.value = new Set()
  }

  /**
   * 按现存图元素收敛选中集，移除已失效的节点与边标识。
   * @param liveNodeIds 当前仍存在的节点标识列表
   * @param liveEdgeIds 当前仍存在的边标识列表
   */
  function prune(
    liveNodeIds: readonly string[],
    liveEdgeIds: readonly string[],
  ): void {
    nodeIds.value = keepAlive(nodeIds.value, liveNodeIds)
    edgeIds.value = keepAlive(edgeIds.value, liveEdgeIds)
  }

  return {
    hasSelection,
    selectedNodeIds,
    selectedEdgeIds,
    select,
    toggle,
    selectNodes,
    clear: () => select(null),
    isNodeSelected: (id: string) => nodeIds.value.has(id),
    isEdgeSelected: (id: string) => edgeIds.value.has(id),
    prune,
  }
}

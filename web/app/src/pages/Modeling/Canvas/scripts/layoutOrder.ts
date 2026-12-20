/** @fileoverview 按上下游端口重心排列同层节点以减少连线交叉。 */
import type {
  ModelingGraph,
  ModelingOperator,
  ModelingPort,
} from '@dt/contracts'

const MAX_SWEEPS = 8 // 双向重排最大轮数

/** 节点在分层布局中的槽位信息。 */
interface Slot {
  rank: number
  row: number
  count: number
  parents: Endpoint[]
  children: Endpoint[]
}

/** 连线端点及其相对端口偏移。 */
interface Endpoint {
  slot: Slot
  offset: number
}

/** 跨层有向连线。 */
interface Link {
  from: Endpoint
  to: Endpoint
}

/**
 * 计算指定端口在端口列表中的归一化位置。
 * @param ports 端口定义列表
 * @param name 目标端口名称
 */
function offsetOf(
  ports: readonly ModelingPort[] | undefined,
  name: string,
): number {
  if (!ports) return 0.5
  const index = ports.findIndex((port) => port.name === name)
  return index < 0 ? 0.5 : (index + 1) / (ports.length + 1)
}

/**
 * 构建跨层有效连线列表并建立槽位邻接关系。
 * @param graph 建模流程图
 * @param slots 节点编号到槽位的映射
 * @param operators 算子定义映射
 */
function linksOf(
  graph: ModelingGraph,
  slots: ReadonlyMap<string, Slot>,
  operators?: ReadonlyMap<string, ModelingOperator>,
): Link[] {
  const specs = new Map(
    graph.nodes.map((node) => [node.id, operators?.get(node.operator)]),
  )
  const links: Link[] = []
  for (const edge of graph.edges) {
    const source = slots.get(edge.from_node)
    const target = slots.get(edge.to_node)
    if (!source || !target || source.rank >= target.rank) continue
    const from = {
      slot: source,
      offset: offsetOf(specs.get(edge.from_node)?.outputs, edge.from_port),
    }
    const to = {
      slot: target,
      offset: offsetOf(specs.get(edge.to_node)?.inputs, edge.to_port),
    }
    target.parents.push(from)
    source.children.push(to)
    links.push({ from, to })
  }
  return links
}

/** 计算连线端点在当前列中的归一化纵向位置。 */
function heightAt({ slot, offset }: Endpoint): number {
  return (slot.row + offset) / slot.count
}

/**
 * 计算节点在指定方向上关联端点的平均纵向位置。
 * @param slot 目标节点槽位
 * @param side 关联端点的方向
 */
function centerOf(slot: Slot, side: 'parents' | 'children'): number {
  const ends = slot[side]
  if (!ends.length) return (slot.row + 0.5) / slot.count
  return ends.reduce((sum, end) => sum + heightAt(end), 0) / ends.length
}

/**
 * 估算跨层连线集合中的交叉数量。
 * @param links 跨层连线列表
 */
function crossings(links: Link[]): number {
  const lines = links.map(({ from, to }) => {
    const start = from.slot.rank,
      end = to.slot.rank
    const first = heightAt(from),
      last = heightAt(to)
    /**
     * 计算连线在指定列位置处的纵向坐标。
     * @param rank 列层级索引
     */
    const at = (rank: number) =>
      rank === end
        ? last
        : first + ((last - first) * (rank - start)) / (end - start)
    return { start, end, at }
  })
  let count = 0
  for (const a of lines) {
    for (const b of lines) {
      if (a === b) break
      const left = Math.max(a.start, b.start)
      const right = Math.min(a.end, b.end)
      if (left >= right) continue
      if ((a.at(left) - b.at(left)) * (a.at(right) - b.at(right)) < 0) count++
    }
  }
  return count
}

/**
 * 提取跨越多层且两端均独居一列的绕行连线描述。
 * @param links 跨层连线列表
 */
function bypassesOf(links: Link[]) {
  return links
    .filter(
      ({ from, to }) =>
        from.slot.count === 1 &&
        to.slot.count === 1 &&
        to.slot.rank > from.slot.rank + 1,
    )
    .map(({ from, to }) => ({
      start: from.slot.rank,
      end: to.slot.rank,
      isAbove: from.offset + to.offset < 1,
    }))
}

/**
 * 优化各列节点顺序并返回交叉最少的列序与绕行连线信息。
 * @param columns 初始分列节点编号
 * @param graph 建模流程图
 * @param operators 算子定义映射
 */
export function orderColumns(
  columns: string[][],
  graph: ModelingGraph,
  operators?: ReadonlyMap<string, ModelingOperator>,
) {
  const slots = new Map<string, Slot>()
  const layers = columns.map((column, rank) =>
    column.map((id, row) => {
      const slot: Slot = {
        rank,
        row,
        count: column.length,
        parents: [],
        children: [],
      }
      slots.set(id, slot)
      return { id, slot }
    }),
  )
  const links = linksOf(graph, slots, operators)
  const reversed = [...layers].reverse()
  let best = columns
  let minimum = crossings(links)
  for (let pass = 0; pass < MAX_SWEEPS && minimum > 0; pass++) {
    const forward = pass % 2 === 0
    for (const layer of forward ? layers : reversed) {
      const side = forward ? 'parents' : 'children'
      layer.sort((a, b) => centerOf(a.slot, side) - centerOf(b.slot, side))
      layer.forEach(({ slot }, row) => {
        slot.row = row
      })
    }
    const score = crossings(links)
    if (score >= minimum) continue
    minimum = score
    best = layers.map((layer) => layer.map((node) => node.id))
  }
  return { columns: best, bypasses: bypassesOf(links) }
}

/** @fileoverview 标准图正交连接与跨层侧通道。 */
import { orderHeaders } from './diagramHeaders'
import type { Placement } from './diagramPlacement'
import type { Group, Point, Position, Segment } from './diagramTypes'
import { MARGIN, TRACK } from './diagramTypes'
import { required } from './required'

/**
 * 计算指定连线组对应的右侧垂直走线横坐标。
 * @param state 布局放置状态
 * @param index 连线组索引
 */
function railPosition(state: Placement, index: number): number {
  return (
    state.document.paper.width -
    MARGIN -
    state.gutter +
    24 +
    (state.plan.count - 1 - required(state.plan.lanes.get(index))) * TRACK
  )
}
/**
 * 排序各展示行出入通道中的连线组索引。
 * @param state 布局放置状态
 */
function orderChannels(state: Placement) {
  state.incoming.forEach((ids, row) => {
    state.incoming[row] = orderHeaders(ids, row, state.groups, {
      positions: state.positions,
      lanes: state.plan.lanes,
      railX: (index) => railPosition(state, index),
    })
  })
  /**
   * 获取指定连线组源节点中最靠左的横坐标。
   * @param index 连线组索引
   */
  const left = (index: number) =>
    Math.min(
      ...required(state.groups[index]).sources.map(
        (id) => required(state.positions.get(id)).x,
      ),
    )
  state.outgoing.forEach((ids) =>
    ids.sort((first, second) => left(second) - left(first)),
  )
}
/** 单组连线的路由上下文与汇合点集合。 */
interface Network {
  index: number
  sources: Position[]
  group: Group
  lane: number | undefined
  railX: number
  joins: number[]
}
/** 为布局中的各连线组生成正交连接线段。 */
class Connections {
  readonly segments: Segment[] = []
  /**
   * 构造连线生成器。
   * @param state 布局放置状态
   */
  constructor(readonly state: Placement) {}
  /**
   * 追加一条非零长度的连接线段。
   * @param group 所属连线组索引
   * @param start 线段起点
   * @param end 线段终点
   * @param arrow 是否在终点绘制箭头
   */
  add(group: number, start: Point, end: Point, arrow = false) {
    if (start[0] !== end[0] || start[1] !== end[1])
      this.segments.push({ group, start, end, arrow })
  }
  /**
   * 绘制连线组从源节点引出至侧通道的线段。
   * @param network 连线组路由上下文
   */
  sources(network: Network) {
    if (network.lane === undefined) return
    for (const position of network.sources) {
      const y =
        required(this.state.bottoms[position.row]) +
        16 +
        required(this.state.outgoing[position.row]).indexOf(network.index) *
          TRACK
      this.add(network.index, [position.x, position.bottom], [position.x, y])
      this.add(network.index, [position.x, y], [network.railX, y])
      network.joins.push(y)
    }
  }
  /**
   * 绘制连线组接入指定目标行的汇流线与入箭线段。
   * @param network 连线组路由上下文
   * @param row 目标展示行索引
   */
  targets(network: Network, row: number) {
    const children = network.group.targets
      .map((id) => required(this.state.positions.get(id)))
      .filter((position) => position.row === row)
    const incoming = required(this.state.incoming[row])
    const y =
      required(this.state.centers[row]) -
      85 -
      (incoming.length - 1 - incoming.indexOf(network.index)) * TRACK
    const xs = children.map((position) => position.x)
    if (network.lane === undefined) {
      for (const position of network.sources) {
        xs.push(position.x)
        this.add(network.index, [position.x, position.bottom], [position.x, y])
      }
    } else {
      xs.push(network.railX)
      network.joins.push(y)
    }
    this.add(network.index, [Math.min(...xs), y], [Math.max(...xs), y])
    for (const position of children)
      this.add(
        network.index,
        [position.x, y],
        [position.x, position.y - 45],
        true,
      )
  }
  /**
   * 生成单个连线组的全部正交线段。
   * @param group 连线组定义
   * @param index 连线组索引
   */
  group(group: Group, index: number) {
    const sources = group.sources.map((id) =>
      required(this.state.positions.get(id)),
    )
    const targetRows = [
      ...new Set(
        group.targets.map((id) => required(this.state.positions.get(id)).row),
      ),
    ].sort((first, second) => first - second)
    const lane = this.state.plan.lanes.get(index)
    const network: Network = {
      group,
      index,
      sources,
      lane,
      railX: lane === undefined ? 0 : railPosition(this.state, index),
      joins: [],
    }
    this.sources(network)
    for (const row of targetRows) this.targets(network, row)
    if (lane !== undefined)
      this.add(
        index,
        [network.railX, Math.min(...network.joins)],
        [network.railX, Math.max(...network.joins)],
      )
  }
}
/**
 * 为已放置完成的布局状态生成全部连接线段。
 * @param state 布局放置状态
 */
export function connectRows(state: Placement): Segment[] {
  orderChannels(state)
  const connections = new Connections(state)
  state.groups.forEach((group, index) => connections.group(group, index))
  return connections.segments
}

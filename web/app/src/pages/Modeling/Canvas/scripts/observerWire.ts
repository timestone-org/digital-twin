/** @fileoverview 观察连线与计算连线共享指针手势，来源兼容性使用服务端的图校验。 */
import type { ModelingGraph, ModelingObservation } from '@dt/contracts'
import { nodeIdOf, portHitOf } from './portHits'
import type { WireEnd } from './portHits'
import { OBSERVER_REQUIREMENTS } from './observerCatalog'
import type { ObservationSources } from './observerCatalog'

/** 观察连线解析结果或拒绝原因。 */
export type ObserverWire =
  { node: string; port: string; existing: string } | { reason: string }
/**
 * 解析拖拽连线是否涉及观察卡片及其目标端口。
 * @param graph 建模流程图
 * @param sources 可用观察来源查询接口
 * @param from 拖拽起点端点信息
 * @param target 指针释放位置的页面元素
 */
export function observerWire(
  graph: ModelingGraph,
  sources: ObservationSources,
  from: WireEnd,
  target: HTMLElement | null,
): ObserverWire | null {
  const hit = portHitOf(target)
  const toId = hit?.node ?? nodeIdOf(target)
  const observations = graph.observations ?? []
  const sourceObs = observations.find((o) => o.id === from.node)
  const destObs = observations.find((o) => o.id === toId)
  const obs = sourceObs ?? destObs
  if (!obs) return null
  if (sourceObs && destObs) return { reason: '观察图只能读取算子的输出口' }
  if (!toId) return { reason: '请将观察图连到具名输出口' }
  if (sourceObs) return reconnect(obs, toId, hit, sources)
  return reconnect(obs, from.node, from, sources)
}
/**
 * 校验并构建观察节点重连目标或返回拒绝原因。
 * @param obs 目标观察定义
 * @param node 目标算子节点编号
 * @param source 命中的端口端点
 * @param sources 可用观察来源查询接口
 */
function reconnect(
  obs: ModelingObservation,
  node: string,
  source: WireEnd | null,
  sources: ObservationSources,
): ObserverWire {
  if (source && source.side !== 'out') return { reason: '请连接算子的输出口' }
  const ports = sources.portsFor(node, obs.kind)
  if (!ports.length || (source && !ports.includes(source.port)))
    return { reason: OBSERVER_REQUIREMENTS[obs.kind] }
  return {
    node,
    port: source ? source.port : uniquePort(ports),
    existing: obs.id,
  }
}
/**
 * 当候选端口唯一时返回该端口名称，否则返回空串。
 * @param ports 候选输出端口列表
 */
function uniquePort(ports: string[]): string {
  return ports.length === 1 ? (ports[0] ?? '') : ''
}

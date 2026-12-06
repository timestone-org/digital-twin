/** @fileoverview 观察连线与计算连线共享指针手势，来源兼容性使用服务端的图校验。 */
import type { ModelingGraph, ModelingObservation } from '@dt/contracts'
import { nodeIdOf, portHitOf } from './portHits'
import type { WireEnd } from './portHits'
import { OBSERVER_REQUIREMENTS } from './observerCatalog'
import type { ObservationSources } from './observerCatalog'

export type ObserverWire =
  { node: string; port: string; existing: string } | { reason: string }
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
function uniquePort(ports: string[]): string {
  return ports.length === 1 ? (ports[0] ?? '') : ''
}

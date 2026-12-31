/** @fileoverview 维护页面内已渲染绑定序列的只读快照，供外部检查而不重复发起请求。 */
import type { BindingView } from '@dt/contracts'
import type { BindingSlot, RuntimeDataSource } from '@dt/runtime'

/** 按节点与绑定查询已渲染序列槽位的函数类型。 */
export type ReadRenderedSeries = (
  nodeId: string,
  binding: BindingView,
) => BindingSlot | undefined

/** 创建带写入、读取与清空能力的渲染序列快照容器。 */
export function createRenderedSeries(): {
  observe: NonNullable<RuntimeDataSource['observeSeries']>
  read: ReadRenderedSeries
  clear: () => void
} {
  const nodes = new Map<
    string,
    { identity: Map<string, string>; slots: ReadonlyMap<string, BindingSlot> }
  >()
  return {
    observe: (nodeId, bindings, slots) => {
      const snapshot = {
        identity: new Map(bindings.map((one) => [one.id, JSON.stringify(one)])),
        slots,
      }
      nodes.set(nodeId, snapshot)
      return () => {
        if (nodes.get(nodeId) === snapshot) nodes.delete(nodeId)
      }
    },
    read: (nodeId, binding) => {
      const snapshot = nodes.get(nodeId)
      if (snapshot?.identity.get(binding.id) !== JSON.stringify(binding))
        return undefined
      return snapshot.slots.get(binding.fieldKey)
    },
    clear: () => nodes.clear(),
  }
}

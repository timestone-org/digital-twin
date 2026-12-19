/**
 * @fileoverview 单值实时槽的鲜度与通道有效性判定。
 * 供动画、模型特效、部件效果缝合共用，避免 `twinMath` 与子控制模块间出现循环依赖。
 */
import type { ModuleSlotMeta } from '@dt/contracts'

import type { TwinSceneValueMeta } from './types'

/** HTTP 台账标量显式声明 dependsOnRealtime=false，不随 WebSocket 断连而过期。 */
function isRealtimeSlot(slot: ModuleSlotMeta): boolean {
  return slot.timestampMs !== undefined && slot.dependsOnRealtime !== false
}

/**
 * 判一格标量绑定槽此刻是否可驱动实时动画/特效。
 * - 未传 `meta`（设计态）：一律放行；
 * - 槽位存在且 `state !== 'ok'` 或 `isStale === true`：一律拦截；
 * - 通道非 `open` 时：仅保留显式 `dependsOnRealtime === false` 的静态/台账槽。
 * @param meta 运行态逐槽状态与通道连接态
 * @param fieldKey 该行的绑定 fieldKey
 */
export function isLiveScalarSlot(
  meta: TwinSceneValueMeta | undefined,
  fieldKey: string,
): boolean {
  if (meta === undefined) return true
  const disconnected =
    meta.connectionState !== undefined && meta.connectionState !== 'open'
  const slot = meta.slots?.[fieldKey]
  if (slot !== undefined) {
    if (slot.state !== 'ok' || slot.isStale === true) return false
    if (disconnected && isRealtimeSlot(slot)) return false
    return true
  }
  return !disconnected
}

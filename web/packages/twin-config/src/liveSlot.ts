/** @fileoverview 判断单值实时绑定槽是否处于可用鲜度与连接状态。 */
import type { ModuleSlotMeta } from '@dt/contracts'

import type { TwinSceneValueMeta } from './types'

/**
 * 判断槽位是否依赖实时连接通道。
 * @param slot 槽位元信息
 */
function isRealtimeSlot(slot: ModuleSlotMeta): boolean {
  return slot.timestampMs !== undefined && slot.dependsOnRealtime !== false
}

/**
 * 判断指定标量绑定槽当前是否可用于驱动动画或特效。
 * @param meta 运行态槽位状态与连接态
 * @param fieldKey 绑定字段键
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

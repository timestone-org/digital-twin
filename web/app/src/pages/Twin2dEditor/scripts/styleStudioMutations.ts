/**
 * @fileoverview 节点样式工作台的纯配置变更、录制差异写回、目标有效性校验及锁定集合管理函数。
 */
import type {
  Pt,
  Twin2dConfig,
  Twin2dNodeStyle,
  Twin2dVariant,
} from '@dt/twin2d'

import { findTwin2dPrim, updatePrim } from './primOps'
import {
  twin2dNodeStyleOf,
  updateNodeStyle,
  updateVariant,
  writeNodeStyle,
} from './styleOps'
import { nudgePrimBy, type Twin2dStudioTarget } from './styleStudioOps'
import {
  diffPrimToPatch,
  diffPrimsToVariant,
  effectivePrimForVariant,
  withVariantPrimPatch,
} from './styleStudioVariants'

/**
 * 校验当前工作台检查器目标在最新节点样式中是否仍然有效。
 * @param style 当前节点样式
 * @param target 检查器目标
 */
export function isStudioTargetValid(
  style: Twin2dNodeStyle,
  target: Twin2dStudioTarget,
): boolean {
  switch (target.kind) {
    case 'root':
      return true
    case 'prim':
      return findTwin2dPrim(style.prims, target.id) !== null
    case 'port':
      return style.ports.some((item) => item.id === target.id)
    case 'slot':
      return style.slots.some((item) => item.key === target.key)
    case 'variant':
      return style.variants.some((item) => item.id === target.id)
  }
}

/**
 * 提交画布草稿样式变更；处于变体录制态时仅将图元差异写入录制变体。
 * @param config 当前配置
 * @param base 基准节点样式
 * @param recording 当前录制中的变体或 null
 * @param edited 画布编辑产出的新样式
 */
export function commitStudioStyleChange(
  config: Twin2dConfig,
  base: Twin2dNodeStyle | null,
  recording: Twin2dVariant | null,
  edited: Twin2dNodeStyle,
): Twin2dConfig {
  if (base === null || recording === null) {
    return writeNodeStyle(config, edited)
  }
  let nextConfig = config
  let activeStyle = base
  if (edited.size !== base.size || edited.ports !== base.ports) {
    nextConfig = updateNodeStyle(nextConfig, activeStyle, {
      size: edited.size,
      ports: edited.ports,
    })
    activeStyle = twin2dNodeStyleOf(nextConfig, activeStyle.id) ?? activeStyle
  }
  const nextVariant = diffPrimsToVariant(base.prims, edited.prims, recording)
  if (nextVariant !== recording) {
    nextConfig = updateVariant(nextConfig, activeStyle, nextVariant)
  }
  return nextConfig
}

/**
 * 按位移增量微调指定图元位置；录制态下只写变体补丁。
 * @param input 当前配置、节点样式、图元 ID、录制变体及位移增量
 */
export function nudgeStudioPrim(input: {
  config: Twin2dConfig
  style: Twin2dNodeStyle
  primId: string
  recording: Twin2dVariant | null
  delta: Pt
}): { config: Twin2dConfig; mergeKey: string } | null {
  const found = findTwin2dPrim(input.style.prims, input.primId)
  if (found === null) return null
  if (input.recording !== null) {
    const current = effectivePrimForVariant(
      found.prim,
      input.recording.patch[found.prim.id],
    )
    const moved = nudgePrimBy(current, input.style.size, input.delta)
    if (moved === current) return null
    const nextVariant = withVariantPrimPatch(
      input.recording,
      found.prim.id,
      diffPrimToPatch(found.prim, moved),
    )
    return {
      config: updateVariant(input.config, input.style, nextVariant),
      mergeKey: `studio:rec-nudge:${input.style.id}:${input.recording.id}:${found.prim.id}`,
    }
  }
  const moved = nudgePrimBy(found.prim, input.style.size, input.delta)
  if (moved === found.prim) return null
  return {
    config: updatePrim(input.config, input.style, moved),
    mergeKey: `studio:nudge:${input.style.id}:${moved.id}`,
  }
}

/**
 * 切换指定图元的显隐状态；录制态下仅记录为该变体的补丁。
 * @param config 当前配置
 * @param style 当前节点样式
 * @param primId 目标图元 ID
 * @param recording 当前录制中的变体或 null
 */
export function toggleStudioPrimHidden(
  config: Twin2dConfig,
  style: Twin2dNodeStyle,
  primId: string,
  recording: Twin2dVariant | null,
): Twin2dConfig {
  const found = findTwin2dPrim(style.prims, primId)
  if (found === null) return config
  if (recording !== null) {
    const current = effectivePrimForVariant(
      found.prim,
      recording.patch[found.prim.id],
    )
    const toggled = { ...current, hidden: !current.hidden }
    const nextVariant = withVariantPrimPatch(
      recording,
      found.prim.id,
      diffPrimToPatch(found.prim, toggled),
    )
    return updateVariant(config, style, nextVariant)
  }
  return updatePrim(config, style, {
    ...found.prim,
    hidden: !found.prim.hidden,
  })
}

/**
 * 在会话级锁定集合中切换指定图元的锁定状态并返回新集合。
 * @param current 原锁定集合
 * @param primId 目标图元 ID
 */
export function toggleLockedPrimId(
  current: ReadonlySet<string>,
  primId: string,
): ReadonlySet<string> {
  if (primId === '') return current
  const next = new Set(current)
  if (next.has(primId)) next.delete(primId)
  else next.add(primId)
  return next
}

/**
 * 从会话级锁定集合中剔除已不存在于当前图元树中的失效 ID。
 * @param current 原锁定集合
 * @param style 当前节点样式
 */
export function pruneLockedPrimIds(
  current: ReadonlySet<string>,
  style: Twin2dNodeStyle,
): ReadonlySet<string> {
  if (current.size === 0) return current
  let changed = false
  const next = new Set<string>()
  for (const id of current) {
    if (findTwin2dPrim(style.prims, id) !== null) next.add(id)
    else changed = true
  }
  return changed ? next : current
}

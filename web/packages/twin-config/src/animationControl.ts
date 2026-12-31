/** @fileoverview 单动画控制配置、点位条件与运行值缝合。 */
import { animationRowFieldKey } from './constants'
import { isLiveScalarSlot } from './liveSlot'
import { clampedOr, oneOf } from './normalizeShared'
import { isRecord, toArray, toFiniteNumber, trimmedString } from './sanitize'
import type { TwinSceneValueMeta } from './types'

import {
  ANIMATION_LOOPS,
  ANIMATION_MODES,
  ANIMATION_OPERATORS,
  ANIMATION_STOPS,
  type TwinAnimationControl,
  type TwinAnimationValues,
} from './animationTypes'
export { ANIMATION_OPERATORS } from './animationTypes'
export type {
  TwinAnimationControl,
  TwinAnimationValues,
} from './animationTypes'

const MIN_ANIMATION_SPEED = 0.05 // 播放倍速下限
const MAX_ANIMATION_SPEED = 4 // 播放倍速上限

/**
 * 归一化动画控制清单，同名剪辑仅保留首条记录。
 * @param raw 原始动画控制清单
 */
export function normalizeAnimationControls(
  raw: unknown,
): TwinAnimationControl[] {
  const controls = new Map<string, TwinAnimationControl>()
  for (const entry of toArray(raw)) {
    if (!isRecord(entry)) continue
    const clip = trimmedString(entry.clip)
    if (clip === '' || controls.has(clip)) continue
    controls.set(clip, {
      clip,
      name: trimmedString(entry.name),
      mode: oneOf(entry.mode, ANIMATION_MODES, 'off'),
      operator: oneOf(entry.operator, ANIMATION_OPERATORS, 'eq'),
      threshold: toFiniteNumber(entry.threshold) ?? 1,
      speed: clampedOr(
        entry.speed,
        1,
        MIN_ANIMATION_SPEED,
        MAX_ANIMATION_SPEED,
      ),
      stop: oneOf(entry.stop, ANIMATION_STOPS, 'pause'),
      restart: entry.restart === true,
      loop: oneOf(entry.loop, ANIMATION_LOOPS, 'repeat'),
      missing: oneOf(entry.missing, ANIMATION_STOPS, 'pause'),
    })
  }
  return [...controls.values()]
}

/**
 * 判断动画触发条件是否成立，无法解析为数值时返回 null。
 * @param control 比较符与阈值配置
 * @param raw 原始点位读数
 */
export function animationCondition(
  control: Pick<TwinAnimationControl, 'operator' | 'threshold'>,
  raw: unknown,
): boolean | null {
  const value = typeof raw === 'boolean' ? Number(raw) : toFiniteNumber(raw)
  if (value === null) return null
  const threshold = control.threshold
  switch (control.operator) {
    case 'eq':
      return value === threshold
    case 'neq':
      return value !== threshold
    case 'gt':
      return value > threshold
    case 'gte':
      return value >= threshold
    case 'lt':
      return value < threshold
    case 'lte':
      return value <= threshold
  }
}

/**
 * 按控制清单顺序提取并映射各剪辑的实时触发值。
 * @param controls 归一化后的动画控制清单
 * @param raw 动画绑定槽读数
 * @param meta 运行态槽位状态与连接态
 */
export function animationValuesOf(
  controls: readonly TwinAnimationControl[],
  raw: unknown,
  meta?: TwinSceneValueMeta,
): TwinAnimationValues {
  const rows = toArray(raw)
  return Object.fromEntries(
    controls.map((control, index) => {
      if (!isLiveScalarSlot(meta, animationRowFieldKey(index))) {
        return [control.clip, null]
      }
      const row = rows[index]
      return [control.clip, isRecord(row) ? row.value : null]
    }),
  )
}

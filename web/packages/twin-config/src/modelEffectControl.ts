/**
 * @fileoverview 模型特效配置的归一化、数组绑定缝合与单变量求值。
 */
import { modelEffectRowFieldKey } from './constants'
import { isLiveScalarSlot } from './liveSlot'
import { isRecord, toFiniteNumber, trimmedString } from './sanitize'
import { oneOf } from './normalizeShared'
import {
  TWIN_MODEL_EFFECT_VAR_MODES,
  type TwinModelEffect,
  type TwinModelEffectValues,
  type TwinModelEffectVarControl,
  type TwinSceneValueMeta,
} from './types'

const DEFAULT_SCALE = 1
const DEFAULT_OFFSET = 0

/** 默认关闭的模型特效配置，兼容所有既有大屏。 */
export const DEFAULT_MODEL_EFFECT: TwinModelEffect = {
  enabled: false,
  effectId: '',
  theme: '',
  xray: false,
  layerOverrides: {},
  showControls: false,
  variables: [],
}

function normalizeLayerOverrides(raw: unknown): Record<string, boolean> {
  if (!isRecord(raw)) return {}
  const out: Record<string, boolean> = {}
  for (const [key, value] of Object.entries(raw)) {
    const clean = key.trim()
    if (clean !== '' && typeof value === 'boolean') out[clean] = value
  }
  return out
}

/** 归一化模型特效变量控制清单，按变量 key 去重并保序。 */
export function normalizeModelEffectVariables(
  raw: unknown,
): TwinModelEffectVarControl[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: TwinModelEffectVarControl[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const key = trimmedString(item.key)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    out.push({
      key,
      label: trimmedString(item.label),
      unit: trimmedString(item.unit),
      min: toFiniteNumber(item.min) ?? null,
      max: toFiniteNumber(item.max) ?? null,
      mode: oneOf(item.mode, TWIN_MODEL_EFFECT_VAR_MODES, 'default'),
      staticValue: toFiniteNumber(item.staticValue) ?? 0,
      scale: toFiniteNumber(item.scale) ?? DEFAULT_SCALE,
      offset: toFiniteNumber(item.offset) ?? DEFAULT_OFFSET,
      fallback: toFiniteNumber(item.fallback) ?? 0,
    })
  }
  return out
}

/** 归一化挂在模型上的特效配置。 */
export function normalizeModelEffect(raw: unknown): TwinModelEffect {
  if (!isRecord(raw)) {
    return {
      ...DEFAULT_MODEL_EFFECT,
      layerOverrides: {},
      variables: [],
    }
  }
  return {
    enabled: raw.enabled === true,
    effectId: trimmedString(raw.effectId),
    theme: trimmedString(raw.theme),
    xray: raw.xray === true,
    layerOverrides: normalizeLayerOverrides(raw.layerOverrides),
    showControls: raw.showControls === true,
    variables: normalizeModelEffectVariables(raw.variables),
  }
}

/** 把数组槽 `modelEffectValues` 按变量控制顺序缝成按变量 key 索引的实时值袋。 */
export function modelEffectValuesOf(
  controls: readonly TwinModelEffectVarControl[],
  raw: unknown,
  meta?: TwinSceneValueMeta,
): TwinModelEffectValues {
  const rows: unknown[] = Array.isArray(raw) ? raw : []
  const out: TwinModelEffectValues = {}
  controls.forEach((control, index) => {
    if (!isLiveScalarSlot(meta, modelEffectRowFieldKey(index))) return
    const row = rows[index]
    if (isRecord(row) && 'value' in row) {
      out[control.key] = row.value
    }
  })
  return out
}

/** 把点位原始值（数字、布尔或数值字符串）转成有限数；无效给 null。 */
export function parseEffectScalar(raw: unknown): number | null {
  if (typeof raw === 'boolean') return raw ? 1 : 0
  return toFiniteNumber(raw)
}

/**
 * 结合单变量控制规则、实时值与特效包默认值算出最终数值。
 * @param control 变量控制规则；未配置时走默认值
 * @param rawLive 来自点位或模拟覆盖的原始值
 * @param defaultValue 特效包里声明的默认值
 */
export function resolveModelEffectScalar(
  control: TwinModelEffectVarControl | undefined,
  rawLive: unknown,
  defaultValue: number,
): number {
  if (control === undefined) return defaultValue
  if (control.mode === 'static') return control.staticValue
  const parsed = parseEffectScalar(rawLive)
  const fallback = control.mode === 'point' ? control.fallback : defaultValue
  if (parsed === null) return fallback
  const mapped = parsed * control.scale + control.offset
  return Number.isFinite(mapped) ? mapped : fallback
}

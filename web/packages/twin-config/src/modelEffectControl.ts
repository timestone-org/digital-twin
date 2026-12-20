/** @fileoverview 模型特效配置的归一化、绑定值映射与变量求值。 */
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

const DEFAULT_SCALE = 1 // 特效变量默认缩放系数
const DEFAULT_OFFSET = 0 // 特效变量默认偏移量

// 默认关闭的模型特效配置
export const DEFAULT_MODEL_EFFECT: TwinModelEffect = {
  enabled: false,
  effectId: '',
  theme: '',
  xray: false,
  layerOverrides: {},
  showControls: false,
  variables: [],
}

/**
 * 归一化模型特效图层显隐覆盖表。
 * @param raw 原始覆盖表数据
 */
function normalizeLayerOverrides(raw: unknown): Record<string, boolean> {
  if (!isRecord(raw)) return {}
  const out: Record<string, boolean> = {}
  for (const [key, value] of Object.entries(raw)) {
    const clean = key.trim()
    if (clean !== '' && typeof value === 'boolean') out[clean] = value
  }
  return out
}

/**
 * 归一化模型特效变量控制清单，按变量键去重并保留顺序。
 * @param raw 原始变量控制清单
 */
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

/**
 * 归一化挂在模型上的特效配置。
 * @param raw 原始特效配置
 */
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

/**
 * 按变量控制顺序提取并映射各变量的实时值。
 * @param controls 归一化后的变量控制清单
 * @param raw 模型特效绑定槽读数
 * @param meta 运行态槽位状态与连接态
 */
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

/**
 * 将原始标量值解析为有限数值，无效时返回 null。
 * @param raw 原始读数
 */
export function parseEffectScalar(raw: unknown): number | null {
  if (typeof raw === 'boolean') return raw ? 1 : 0
  return toFiniteNumber(raw)
}

/**
 * 结合控制规则、实时值与默认值计算特效变量最终数值。
 * @param control 变量控制规则
 * @param rawLive 实时原始读数
 * @param defaultValue 特效声明的默认值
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

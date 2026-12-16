/**
 * @fileoverview 模型详情页 v2 多插件特效方案的纯逻辑编排助手：增删实例、聚合变量与导出定义。
 */
import type { EffectPlugin, ModelEffectVariable } from '@dt/contracts'

import {
  buildDefaultPluginConfig,
  cloneConfigValue,
} from './effectPluginHelpers'

export interface DraftPluginSlot {
  key: string
  label: string
  pluginId: string
  pluginSlug: string
  pluginVersion: string
  defaultEnabled: boolean
  config: Record<string, unknown>
}

export interface DraftCoordTransform {
  position: [number, number, number]
  rotation: [number, number, number]
  scale: number
}

export function defaultCoordTransform(): DraftCoordTransform {
  return { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }
}

/** 为模型新增一个已发布插件的实例槽位，自动去重 key。 */
export function createPluginSlot(
  plugin: EffectPlugin,
  existing: readonly DraftPluginSlot[],
): DraftPluginSlot {
  const base =
    plugin.slug.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'plugin'
  let candidate = base
  let suffix = 2
  const used = new Set(existing.map((s) => s.key))
  while (used.has(candidate)) {
    candidate = `${base}_${suffix}`
    suffix += 1
  }
  return {
    key: candidate,
    label: plugin.name,
    pluginId: plugin.id,
    pluginSlug: plugin.slug,
    pluginVersion: plugin.latestVersion,
    defaultEnabled: true,
    config: buildDefaultPluginConfig(plugin.latestManifest),
  }
}

function isRec(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function toVec3(
  raw: unknown,
  fallback: [number, number, number],
): [number, number, number] {
  if (!Array.isArray(raw) || raw.length < 3) return fallback
  return [Number(raw[0]) || 0, Number(raw[1]) || 0, Number(raw[2]) || 0]
}

function parseCoordTransform(raw: unknown): DraftCoordTransform {
  if (!isRec(raw)) return defaultCoordTransform()
  return {
    position: toVec3(raw.position, [0, 0, 0]),
    rotation: toVec3(raw.rotation, [0, 0, 0]),
    scale: typeof raw.scale === 'number' && raw.scale > 0 ? raw.scale : 1,
  }
}

function readStr(raw: unknown, fallback = ''): string {
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : fallback
}

function parseSlotItem(raw: unknown): DraftPluginSlot | null {
  if (!isRec(raw)) return null
  const key = readStr(raw.key)
  const slug = readStr(raw.pluginSlug)
  if (key === '' || slug === '') return null
  const cloned = isRec(raw.config) ? cloneConfigValue(raw.config) : undefined
  return {
    key,
    label: readStr(raw.label, slug),
    pluginId: readStr(raw.pluginId),
    pluginSlug: slug,
    pluginVersion: readStr(raw.pluginVersion, '1.0.0'),
    defaultEnabled: raw.defaultEnabled !== false,
    config: isRec(cloned) ? cloned : {},
  }
}

/** 从已存 v2 JSON 定义恢复可编辑的槽位列表与坐标变换。 */
export function parseV2Draft(raw: Readonly<Record<string, unknown>>): {
  slots: DraftPluginSlot[]
  coordTransform: DraftCoordTransform
} {
  const slots = Array.isArray(raw.plugins)
    ? raw.plugins
        .map(parseSlotItem)
        .filter((item): item is DraftPluginSlot => item !== null)
    : []
  return { slots, coordTransform: parseCoordTransform(raw.coordTransform) }
}

/** 聚合当前所有槽位涉及到的插件声明变量（按 key 去重）。 */
export function collectVariablesForSlots(
  slots: readonly DraftPluginSlot[],
  catalogBySlug: ReadonlyMap<string, EffectPlugin>,
): readonly ModelEffectVariable[] {
  const map = new Map<string, ModelEffectVariable>()
  for (const slot of slots) {
    const plugin = catalogBySlug.get(slot.pluginSlug)
    for (const v of plugin?.latestManifest.variables ?? []) {
      if (!map.has(v.key)) map.set(v.key, v)
    }
  }
  return [...map.values()]
}

function serializeSlot(
  slot: DraftPluginSlot,
  plugin: EffectPlugin | undefined,
): Record<string, unknown> {
  const cloned = cloneConfigValue(slot.config)
  return {
    key: slot.key,
    label: slot.label,
    pluginId: slot.pluginId || (plugin?.id ?? ''),
    pluginSlug: slot.pluginSlug,
    pluginVersion: slot.pluginVersion,
    defaultEnabled: slot.defaultEnabled,
    runtime: plugin?.runtime ?? 'declarative',
    entryFile: plugin?.latestManifest.entry ?? '',
    source: plugin?.source ?? 'builtin',
    config: isRec(cloned) ? cloned : {},
  }
}

/** 构造可供前端实时预览及后端持久化保存的完整 `schemaVersion: 2` 定义对象。 */
export function buildV2Definition(params: {
  name: string
  description: string
  coordTransform: DraftCoordTransform
  slots: readonly DraftPluginSlot[]
  catalogBySlug: ReadonlyMap<string, EffectPlugin>
}): Record<string, unknown> {
  const vars = collectVariablesForSlots(params.slots, params.catalogBySlug).map(
    (v) => ({
      key: v.key,
      label: v.label,
      unit: v.unit,
      kind: v.kind,
      defaultValue: v.defaultValue,
      ...(v.min !== null ? { min: v.min } : {}),
      ...(v.max !== null ? { max: v.max } : {}),
      ...(v.step !== null ? { step: v.step } : {}),
      ...(v.description ? { description: v.description } : {}),
      ...(v.options.length > 0 ? { options: v.options } : {}),
    }),
  )
  return {
    schemaVersion: 2,
    name: params.name.trim() || '模型特效方案',
    description: params.description.trim(),
    coordTransform: {
      position: [...params.coordTransform.position],
      rotation: [...params.coordTransform.rotation],
      scale: params.coordTransform.scale,
    },
    variables: vars,
    plugins: params.slots.map((slot) =>
      serializeSlot(slot, params.catalogBySlug.get(slot.pluginSlug)),
    ),
  }
}

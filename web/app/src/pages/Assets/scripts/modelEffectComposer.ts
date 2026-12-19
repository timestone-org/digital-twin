/**
 * @fileoverview 模型详情页 v2 多插件特效方案的纯逻辑编排助手：增删改排槽位、版本清单解析、聚合变量与导出定义。
 */
import type {
  EffectPlugin,
  EffectPluginDetail,
  EffectPluginManifest,
  EffectPluginRuntime,
  ModelEffectVariable,
} from '@dt/contracts'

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

export interface DraftXrayConfig {
  enabled: boolean
  shellNodeNames: string[]
  shellOpacity: number
  wireframeColor: string
  wireframeOpacity: number
}

export interface DraftScenarioPreset {
  key: string
  label: string
  color: string
  description: string
  presetValues: Record<string, number>
  /** 自动工况匹配的 AND 条件，编辑往返时完整保留。 */
  all?: readonly Record<string, unknown>[]
  /** 自动工况匹配的 OR 条件，编辑往返时完整保留。 */
  any?: readonly Record<string, unknown>[]
  /** 自动工况触发时的图层显隐覆写，编辑往返时完整保留。 */
  layerOverrides?: Record<string, boolean>
  /** 为 false 表示仅工作台手动模拟预设，不参与自动工况匹配。 */
  autoMatch?: boolean
  /** 未被表单直接编辑的其余场景字段，往返时原样保留。 */
  extra?: Record<string, unknown>
}

export interface DraftCameraPreset {
  key: string
  label: string
  position: [number, number, number]
  target: [number, number, number]
  fov: number
}

/** 模型特效方案的大屏交互扩展（外壳透视、快捷工况、推荐视角与保留主题）。 */
export interface DraftSchemeExtras {
  xray: DraftXrayConfig
  scenarios: DraftScenarioPreset[]
  cameraPresets: DraftCameraPreset[]
  themes: readonly Record<string, unknown>[]
}

export function defaultCoordTransform(): DraftCoordTransform {
  return { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }
}

export function defaultSchemeExtras(): DraftSchemeExtras {
  return {
    xray: {
      enabled: false,
      shellNodeNames: [],
      shellOpacity: 0.16,
      wireframeColor: '#00f0ff',
      wireframeOpacity: 0.42,
    },
    scenarios: [],
    cameraPresets: [],
    themes: [],
  }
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

function parseXrayDraft(raw: unknown): DraftXrayConfig {
  const base = defaultSchemeExtras().xray
  if (!isRec(raw)) return base
  const names = Array.isArray(raw.shellNodeNames)
    ? raw.shellNodeNames
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter((name) => name !== '')
    : []
  if (names.length === 0) return base
  const opacity =
    typeof raw.shellOpacity === 'number' && Number.isFinite(raw.shellOpacity)
      ? Math.min(1, Math.max(0.02, raw.shellOpacity))
      : base.shellOpacity
  const wireOpacity =
    typeof raw.wireframeOpacity === 'number' &&
    Number.isFinite(raw.wireframeOpacity)
      ? Math.min(1, Math.max(0.05, raw.wireframeOpacity))
      : base.wireframeOpacity
  return {
    enabled: true,
    shellNodeNames: names,
    shellOpacity: opacity,
    wireframeColor: readStr(raw.wireframeColor, base.wireframeColor),
    wireframeOpacity: wireOpacity,
  }
}

const KNOWN_SCENARIO_KEYS = new Set([
  'key',
  'label',
  'color',
  'description',
  'presetValues',
  'all',
  'any',
  'layerOverrides',
  'autoMatch',
])

function cloneRecordList(raw: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: Record<string, unknown>[] = []
  for (const item of raw) {
    if (!isRec(item)) continue
    const cloned = cloneConfigValue(item)
    out.push(isRec(cloned) ? cloned : { ...item })
  }
  return out
}

function parseBoolRecord(raw: unknown): Record<string, boolean> | undefined {
  if (!isRec(raw)) return undefined
  const out: Record<string, boolean> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'boolean') out[k] = v
  }
  return out
}

function parseScenarioItem(raw: unknown): DraftScenarioPreset | null {
  if (!isRec(raw)) return null
  const key = readStr(raw.key)
  if (key === '') return null
  const presetValues: Record<string, number> = {}
  if (isRec(raw.presetValues)) {
    for (const [k, v] of Object.entries(raw.presetValues)) {
      if (typeof v === 'number' && Number.isFinite(v)) presetValues[k] = v
    }
  }
  const all = cloneRecordList(raw.all)
  const any = cloneRecordList(raw.any)
  const layerOverrides = parseBoolRecord(raw.layerOverrides)
  const extra: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (!KNOWN_SCENARIO_KEYS.has(k)) extra[k] = cloneConfigValue(v)
  }
  return {
    key,
    label: readStr(raw.label, key),
    color: readStr(raw.color, '#00e5ff'),
    description: readStr(raw.description),
    presetValues,
    ...(all !== undefined ? { all } : {}),
    ...(any !== undefined ? { any } : {}),
    ...(layerOverrides !== undefined ? { layerOverrides } : {}),
    ...(typeof raw.autoMatch === 'boolean' ? { autoMatch: raw.autoMatch } : {}),
    ...(Object.keys(extra).length > 0 ? { extra } : {}),
  }
}

function parseCameraPresetItem(raw: unknown): DraftCameraPreset | null {
  if (!isRec(raw)) return null
  const key = readStr(raw.key)
  if (key === '') return null
  const fov =
    typeof raw.fov === 'number' && raw.fov > 5 && raw.fov < 140 ? raw.fov : 42
  return {
    key,
    label: readStr(raw.label, key),
    position: toVec3(raw.position, [4, 3, 4]),
    target: toVec3(raw.target, [0, 1, 0]),
    fov,
  }
}

/** 从已存 v2 JSON 定义恢复可编辑的槽位列表、坐标变换与大屏交互扩展。 */
export function parseV2Draft(raw: Readonly<Record<string, unknown>>): {
  slots: DraftPluginSlot[]
  coordTransform: DraftCoordTransform
  extras: DraftSchemeExtras
} {
  const slots = Array.isArray(raw.plugins)
    ? raw.plugins
        .map(parseSlotItem)
        .filter((item): item is DraftPluginSlot => item !== null)
    : []
  const scenarios = Array.isArray(raw.scenarios)
    ? raw.scenarios
        .map(parseScenarioItem)
        .filter((item): item is DraftScenarioPreset => item !== null)
    : []
  const cameraPresets = Array.isArray(raw.cameraPresets)
    ? raw.cameraPresets
        .map(parseCameraPresetItem)
        .filter((item): item is DraftCameraPreset => item !== null)
    : []
  const themes = Array.isArray(raw.themes)
    ? raw.themes.filter(isRec).map((item) => {
        const cloned = cloneConfigValue(item)
        return isRec(cloned) ? cloned : item
      })
    : []
  return {
    slots,
    coordTransform: parseCoordTransform(raw.coordTransform),
    extras: {
      xray: parseXrayDraft(raw.xray),
      scenarios,
      cameraPresets,
      themes,
    },
  }
}

/** 按方向上移或下移指定槽位，越界时保持原顺序。 */
export function reorderPluginSlots(
  slots: readonly DraftPluginSlot[],
  key: string,
  direction: 'up' | 'down',
): DraftPluginSlot[] {
  const index = slots.findIndex((s) => s.key === key)
  if (index < 0) return [...slots]
  const targetIndex = direction === 'up' ? index - 1 : index + 1
  if (targetIndex < 0 || targetIndex >= slots.length) return [...slots]
  const next = [...slots]
  const current = next[index]
  const swapped = next[targetIndex]
  if (current === undefined || swapped === undefined) return [...slots]
  next[index] = swapped
  next[targetIndex] = current
  return next
}

/** 更新指定槽位的自定义显示名称（空串时保留原名）。 */
export function renamePluginSlot(
  slots: readonly DraftPluginSlot[],
  key: string,
  label: string,
): DraftPluginSlot[] {
  const trimmed = label.trim()
  if (trimmed === '') return [...slots]
  return slots.map((s) => (s.key === key ? { ...s, label: trimmed } : s))
}

/** 按槽位绑定的版本号匹配精确清单，找不到版本详情时回退到插件最新版本清单。 */
export function resolvePluginVersionManifest(
  plugin: EffectPlugin | undefined,
  detail: EffectPluginDetail | undefined,
  pluginVersion: string,
): EffectPluginManifest | undefined {
  const matched = detail?.versions.find((v) => v.version === pluginVersion)
  if (matched !== undefined) return matched.manifest
  return plugin?.latestManifest
}

/** 按槽位版本号解析运行时与入口文件，缺失时回退到插件摘要信息。 */
export function resolvePluginVersionMeta(
  plugin: EffectPlugin | undefined,
  detail: EffectPluginDetail | undefined,
  pluginVersion: string,
): {
  runtime: EffectPluginRuntime
  entryFile: string
  manifest: EffectPluginManifest | undefined
} {
  const matched = detail?.versions.find((v) => v.version === pluginVersion)
  if (matched !== undefined) {
    return {
      runtime: matched.runtime,
      entryFile: matched.entryFile,
      manifest: matched.manifest,
    }
  }
  return {
    runtime: plugin?.runtime ?? 'declarative',
    entryFile: plugin?.latestManifest.entry ?? '',
    manifest: plugin?.latestManifest,
  }
}

/** 判断槽位相对默认配置或默认名称是否已被用户修改。 */
export function isPluginSlotModified(
  slot: DraftPluginSlot,
  plugin: EffectPlugin | undefined,
  detail: EffectPluginDetail | undefined,
): boolean {
  const defaultLabel = plugin?.name ?? slot.pluginSlug
  if (slot.label.trim() !== defaultLabel.trim()) return true
  const manifest = resolvePluginVersionManifest(
    plugin,
    detail,
    slot.pluginVersion,
  )
  const defaults = buildDefaultPluginConfig(manifest)
  return JSON.stringify(slot.config) !== JSON.stringify(defaults)
}

/** 聚合当前所有槽位涉及到的插件声明变量（按 key 去重）。 */
export function collectVariablesForSlots(
  slots: readonly DraftPluginSlot[],
  catalogBySlug: ReadonlyMap<string, EffectPlugin>,
  detailsById?: ReadonlyMap<string, EffectPluginDetail>,
): readonly ModelEffectVariable[] {
  const map = new Map<string, ModelEffectVariable>()
  for (const slot of slots) {
    const plugin = catalogBySlug.get(slot.pluginSlug)
    const detail =
      slot.pluginId !== ''
        ? detailsById?.get(slot.pluginId)
        : plugin !== undefined
          ? detailsById?.get(plugin.id)
          : undefined
    const manifest = resolvePluginVersionManifest(
      plugin,
      detail,
      slot.pluginVersion,
    )
    for (const v of manifest?.variables ?? []) {
      if (!map.has(v.key)) map.set(v.key, v)
    }
  }
  return [...map.values()]
}

function serializeSlot(
  slot: DraftPluginSlot,
  plugin: EffectPlugin | undefined,
  detail: EffectPluginDetail | undefined,
): Record<string, unknown> {
  const cloned = cloneConfigValue(slot.config)
  const meta = resolvePluginVersionMeta(plugin, detail, slot.pluginVersion)
  return {
    key: slot.key,
    label: slot.label,
    pluginId: slot.pluginId || (plugin?.id ?? ''),
    pluginSlug: slot.pluginSlug,
    pluginVersion: slot.pluginVersion,
    defaultEnabled: slot.defaultEnabled,
    runtime: meta.runtime,
    entryFile: meta.entryFile,
    source: plugin?.source ?? 'builtin',
    config: isRec(cloned) ? cloned : {},
  }
}

function serializeExtras(
  extras: DraftSchemeExtras | undefined,
): Record<string, unknown> {
  if (extras === undefined) return {}
  const out: Record<string, unknown> = {}
  if (extras.xray.enabled && extras.xray.shellNodeNames.length > 0) {
    out.xray = {
      shellNodeNames: [...extras.xray.shellNodeNames],
      shellOpacity: extras.xray.shellOpacity,
      wireframeColor: extras.xray.wireframeColor,
      wireframeOpacity: extras.xray.wireframeOpacity,
      wireframeThresholdAngle: 22,
    }
  }
  if (extras.scenarios.length > 0) {
    out.scenarios = extras.scenarios.map((item) => {
      const clonedExtra =
        item.extra !== undefined ? cloneConfigValue(item.extra) : undefined
      return {
        ...(isRec(clonedExtra) ? clonedExtra : {}),
        key: item.key,
        label: item.label.trim() || item.key,
        color: item.color || '#00e5ff',
        description: item.description.trim(),
        presetValues: { ...item.presetValues },
        ...(item.all !== undefined
          ? { all: item.all.map((cond) => cloneConfigValue(cond)) }
          : {}),
        ...(item.any !== undefined
          ? { any: item.any.map((cond) => cloneConfigValue(cond)) }
          : {}),
        ...(item.layerOverrides !== undefined
          ? { layerOverrides: { ...item.layerOverrides } }
          : {}),
        ...(typeof item.autoMatch === 'boolean'
          ? { autoMatch: item.autoMatch }
          : {}),
      }
    })
  }
  if (extras.cameraPresets.length > 0) {
    out.cameraPresets = extras.cameraPresets.map((item) => ({
      key: item.key,
      label: item.label.trim() || item.key,
      position: [...item.position],
      target: [...item.target],
      fov: item.fov,
    }))
  }
  if (extras.themes.length > 0) {
    out.themes = extras.themes.map((item) => cloneConfigValue(item))
  }
  return out
}

/** 构造可供前端实时预览及后端持久化保存的完整 `schemaVersion: 2` 定义对象。 */
export function buildV2Definition(params: {
  name: string
  description: string
  coordTransform: DraftCoordTransform
  slots: readonly DraftPluginSlot[]
  catalogBySlug: ReadonlyMap<string, EffectPlugin>
  detailsById?: ReadonlyMap<string, EffectPluginDetail>
  extras?: DraftSchemeExtras | undefined
}): Record<string, unknown> {
  const vars = collectVariablesForSlots(
    params.slots,
    params.catalogBySlug,
    params.detailsById,
  ).map((v) => ({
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
  }))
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
    ...serializeExtras(params.extras),
    plugins: params.slots.map((slot) => {
      const plugin = params.catalogBySlug.get(slot.pluginSlug)
      const detail =
        slot.pluginId !== ''
          ? params.detailsById?.get(slot.pluginId)
          : plugin !== undefined
            ? params.detailsById?.get(plugin.id)
            : undefined
      return serializeSlot(slot, plugin, detail)
    }),
  }
}

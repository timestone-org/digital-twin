/**
 * @fileoverview 特效插件元数据标签、配置默认值生成、条件显隐求值与 v2 方案构造。
 */
import type {
  DtIntent,
  EffectPlugin,
  EffectPluginCategory,
  EffectPluginConfigField,
  EffectPluginManifest,
  EffectPluginRuntime,
  EffectPluginStatus,
  EffectPluginVersion,
  ModelEffect,
  ModelEffectVariable,
} from '@dt/contracts'
import type { EffectPluginInstanceSpec } from '@dt/three-core'

import { effectPluginProtectedFileBaseUrl } from '@/api/effectPlugins'

// 特效分类显示名称映射
export const CATEGORY_LABELS: Readonly<Record<EffectPluginCategory, string>> = {
  fluid: '流体风道',
  thermal: '热力加湿',
  mechanics: '机械传动',
  environment: '环境舞台',
  indicator: '状态信标',
  material: '材质透视',
  composite: '复合特效',
  custom: '自定义',
}

// 特效运行形态显示名称映射
export const RUNTIME_LABELS: Readonly<Record<EffectPluginRuntime, string>> = {
  declarative: '声明式',
  shader: '着色器 GLSL',
  esm: '脚本 ESM',
}

// 特效发布状态标签与语义色映射
export const STATUS_META: Readonly<
  Record<EffectPluginStatus, { label: string; intent: DtIntent }>
> = {
  draft: { label: '草稿', intent: 'warning' },
  published: { label: '已发布', intent: 'success' },
  deprecated: { label: '已弃用', intent: 'neutral' },
  disabled: { label: '已停用', intent: 'danger' },
}

/**
 * 深拷贝插件配置值。
 * @param val 原始配置值
 */
export function cloneConfigValue(val: unknown): unknown {
  if (val === undefined) return undefined
  return JSON.parse(JSON.stringify(val)) as unknown
}

// 各配置字段类型的默认值工厂映射
const TYPE_DEFAULT_FACTORY: Readonly<
  Record<string, (field: EffectPluginConfigField) => unknown>
> = {
  number: (f) => f.min ?? 0,
  boolean: () => false,
  color: () => '#00e5ff',
  vec3: () => [0, 0, 0],
  path3d: () => [
    [-1, 1, 0],
    [1, 1, 0],
  ],
  bbox3d: () => ({ min: [-1, 0, -1], max: [1, 2, 1] }),
  nodeNameList: () => [],
  list: () => [],
  select: (f) => f.options?.[0]?.value ?? '',
}

/**
 * 按单字段类型给出安全缺省值。
 * @param field 配置字段定义
 */
export function defaultValueForField(field: EffectPluginConfigField): unknown {
  if (field.default !== undefined && field.default !== null) {
    return cloneConfigValue(field.default)
  }
  const factory = TYPE_DEFAULT_FACTORY[field.type]
  return factory !== undefined ? factory(field) : ''
}

/**
 * 为列表项字段定义构造默认条目对象。
 * @param itemFields 列表项子字段定义
 */
export function buildDefaultListItem(
  itemFields: readonly EffectPluginConfigField[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const sub of itemFields) {
    out[sub.key] = defaultValueForField(sub)
  }
  return out
}

/**
 * 从插件清单配置模式生成默认配置对象。
 * @param manifest 插件清单
 */
export function buildDefaultPluginConfig(
  manifest: EffectPluginManifest | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const field of manifest?.configSchema?.fields ?? []) {
    out[field.key] = defaultValueForField(field)
  }
  return out
}

/**
 * 将变量缺省值归一化为可供模拟的数值映射。
 * @param variables 变量定义列表
 */
export function buildDefaultPluginVars(
  variables: readonly ModelEffectVariable[] | undefined,
): Record<string, number> {
  const out: Record<string, number> = {}
  for (const v of variables ?? []) {
    if (typeof v.defaultValue === 'number' && Number.isFinite(v.defaultValue)) {
      out[v.key] = v.defaultValue
    } else if (typeof v.defaultValue === 'boolean') {
      out[v.key] = v.defaultValue ? 1 : 0
    } else {
      out[v.key] = 0
    }
  }
  return out
}

/**
 * 计算字段级显示条件是否满足。
 * @param field 目标字段定义
 * @param current 当前作用域配置对象
 * @param root 根级配置对象
 */
export function isFieldVisible(
  field: EffectPluginConfigField,
  current: Readonly<Record<string, unknown>>,
  root: Readonly<Record<string, unknown>>,
): boolean {
  const cond = field.when
  if (cond == null) return true
  const bag = cond.scope === 'root' ? root : current
  const actual = bag[cond.field]
  if (cond.op === 'neq') return actual !== cond.value
  if (cond.op === 'in') {
    return Array.isArray(cond.value) && cond.value.includes(actual)
  }
  return actual === cond.value
}

/**
 * 构造单插件运行时实例规格。
 * @param plugin 特效插件信息
 * @param version 目标插件版本
 * @param config 实例配置对象
 * @param key 实例标识键
 */
export function buildPluginInstanceSpec(
  plugin: EffectPlugin,
  version: EffectPluginVersion,
  config: Readonly<Record<string, unknown>>,
  key = 'preview_instance',
): EffectPluginInstanceSpec {
  const useProtected =
    version.status === 'draft' || version.publicBaseUrl === ''
  const files = version.files.map((item) => ({
    path: item.path,
    sha256: item.sha256,
    contentType: item.contentType,
  }))
  return {
    key,
    label: plugin.name,
    pluginId: plugin.id,
    pluginSlug: plugin.slug,
    pluginVersion: version.version,
    runtime: version.runtime,
    entryFile: version.entryFile,
    checksum: version.checksum,
    source: plugin.source,
    defaultEnabled: true,
    config,
    files,
    ...(useProtected && plugin.source === 'uploaded'
      ? {
          baseUrl: effectPluginProtectedFileBaseUrl(plugin.id, version.version),
        }
      : {}),
  }
}

/**
 * 将模型特效变量序列化为方案定义结构。
 * @param v 变量定义
 */
function serializeVariableForV2(
  v: ModelEffectVariable,
): Record<string, unknown> {
  return {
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
  }
}

/**
 * 将当前插件与配置打包成模型特效 v2 定义。
 * @param params 方案打包参数
 */
export function buildV2DefinitionFromPlugin(params: {
  schemeName: string
  description: string
  plugin: EffectPlugin
  version: EffectPluginVersion
  config: Readonly<Record<string, unknown>>
  coordTransform?:
    | {
        readonly position: readonly [number, number, number]
        readonly rotation: readonly [number, number, number]
        readonly scale: number
      }
    | undefined
}): Record<string, unknown> {
  const safeKey =
    params.plugin.slug.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48) ||
    'plugin_1'
  const vars = (params.version.manifest.variables ?? []).map(
    serializeVariableForV2,
  )
  return {
    schemaVersion: 2,
    name: params.schemeName.trim() || params.plugin.name,
    description: params.description.trim() || params.plugin.description,
    ...(params.coordTransform !== undefined
      ? {
          coordTransform: {
            position: [...params.coordTransform.position],
            rotation: [...params.coordTransform.rotation],
            scale: params.coordTransform.scale,
          },
        }
      : {}),
    variables: vars,
    plugins: [
      {
        key: safeKey,
        label: params.plugin.name,
        pluginId: params.plugin.id,
        pluginSlug: params.plugin.slug,
        pluginVersion: params.version.version,
        defaultEnabled: true,
        config: cloneConfigValue(params.config) ?? {},
      },
    ],
  }
}

/** 模型特效方案槽位摘要。 */
export interface ModelEffectSlotSummary {
  key: string
  label: string
  defaultEnabled: boolean
}

/**
 * 提取模型特效方案的人类可读槽位摘要。
 * @param effect 模型特效方案
 */
export function buildModelEffectSlotSummaries(
  effect: ModelEffect,
): readonly ModelEffectSlotSummary[] {
  return effect.manifest.layers.map((layer) => ({
    key: layer.key,
    label: layer.label.trim() || '特效图层',
    defaultEnabled: layer.defaultEnabled,
  }))
}

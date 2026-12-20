/**
 * @fileoverview 模块清单序列化工具，将前端模块定义导出为服务端目录 JSON 结构。
 */
import type {
  BindingSpec,
  ConfigField,
  ConfigPreset,
  ModuleManifest,
  ModuleDefaultSize,
  ModuleSubEditor,
} from '@dt/contracts'
import {
  BINDING_DATA_TYPE_DOCS,
  CHROME_KEYS,
  CONFIG_FIELD_TYPE_DOCS,
} from '@dt/contracts'

export const MODULE_CATALOG_VERSION = 1 // 服务端目录格式版本号

/** 序列化后的 JSON 对象结构。 */
export type CatalogJson = { [key: string]: CatalogValue }
/** 序列化后的任意 JSON 值。 */
type CatalogValue =
  string | number | boolean | null | CatalogValue[] | CatalogJson

/**
 * 仅在值非未定义时写入目标对象字段。
 * @param into 目标 JSON 对象
 * @param key 字段键名
 * @param value 待写入的值
 */
function put(
  into: CatalogJson,
  key: string,
  value: CatalogValue | undefined,
): void {
  if (value !== undefined) into[key] = value
}

/**
 * 序列化模块默认尺寸配置。
 * @param value 默认尺寸定义
 */
function size(value: ModuleDefaultSize): CatalogJson {
  const out: CatalogJson = { width: value.width, height: value.height }
  put(out, 'min_width', value.minWidth)
  put(out, 'min_height', value.minHeight)
  return out
}

/**
 * 序列化配置字段的可选项列表。
 * @param field 配置字段定义
 */
function options(field: ConfigField): CatalogValue[] | undefined {
  return field.options?.map((option) => ({
    value: (option.value ?? null) as CatalogValue,
    label: option.label,
  }))
}

/**
 * 序列化配置字段的显示条件。
 * @param field 配置字段定义
 */
function when(field: ConfigField): CatalogJson | undefined {
  const condition = field.when
  if (condition === undefined) return undefined
  const result: CatalogJson = {
    key: condition.key,
    in: condition.in as CatalogValue[],
  }
  put(result, 'scope', condition.scope)
  return result
}

/**
 * 序列化单个配置字段定义。
 * @param field 配置字段定义
 */
function configField(field: ConfigField): CatalogJson {
  const out: CatalogJson = {
    key: field.key,
    label: field.label,
    type: field.type,
  }
  put(out, 'default', field.default as CatalogValue | undefined)
  put(out, 'options', options(field))
  put(out, 'placeholder', field.placeholder)
  put(out, 'group', field.group)
  put(out, 'help', field.help)
  put(out, 'span', field.span)
  put(out, 'when', when(field))
  put(out, 'min', field.min)
  put(out, 'max', field.max)
  put(out, 'step', field.step)
  put(out, 'item_schema', field.itemSchema?.map(configField))
  put(out, 'item_label_key', field.itemLabelKey)
  put(out, 'min_items', field.minItems)
  put(out, 'max_items', field.maxItems)
  put(out, 'fields', field.fields?.map(configField))
  return out
}

/**
 * 序列化数据绑定槽位规范。
 * @param spec 绑定槽位定义
 */
function bindingSpec(spec: BindingSpec): CatalogJson {
  const out: CatalogJson = {
    key: spec.key,
    label: spec.label,
    data_type: spec.dataType,
  }
  put(out, 'is_required', spec.isRequired)
  put(out, 'enum_map', spec.enumMap)
  put(out, 'is_array', spec.isArray)
  put(out, 'is_entity_pinned', spec.isEntityPinned)
  put(out, 'array_fields', spec.arrayFields?.map(bindingSpec))
  put(out, 'is_time_series', spec.isTimeSeries)
  return out
}

/**
 * 原样转换任意 JSON 值供目录输出。
 * @param value 待转换的值
 */
function freeJson(value: unknown): CatalogValue {
  return value as CatalogValue
}

/**
 * 序列化模块配置预设项。
 * @param preset 配置预设定义
 */
function configPreset(preset: ConfigPreset): CatalogJson {
  const out: CatalogJson = { id: preset.id, label: preset.label }
  put(out, 'hint', preset.hint)
  out.config = freeJson(preset.config)
  return out
}

/**
 * 序列化模块子编辑器元数据。
 * @param editor 子编辑器定义
 */
function subEditor(editor: ModuleSubEditor): CatalogJson {
  const out: CatalogJson = {
    config_key: editor.configKey,
    route_name: editor.routeName,
    label: editor.label,
  }
  put(out, 'hint', editor.hint)
  return out
}

/**
 * 序列化单个模块清单为目录条目。
 * @param manifest 模块清单定义
 */
function moduleType(manifest: ModuleManifest): CatalogJson {
  const out: CatalogJson = {
    type: manifest.type,
    display_name: manifest.displayName,
    category: manifest.category,
  }
  put(out, 'description', manifest.description)
  put(out, 'icon', manifest.icon)
  put(out, 'keywords', manifest.keywords)
  out.default_size = size(manifest.defaultSize)
  out.chrome = manifest.chrome ?? 'card'
  put(out, 'is_container', manifest.isContainer)
  put(out, 'region', manifest.region)
  out.version = manifest.version ?? 1
  out.config_schema = manifest.configSchema.map(configField)
  out.bindings = manifest.bindings.map(bindingSpec)
  put(out, 'config_presets', manifest.configPresets?.map(configPreset))
  put(
    out,
    'default_config',
    manifest.defaultConfig === undefined
      ? undefined
      : freeJson(manifest.defaultConfig),
  )
  put(out, 'content_keys', manifest.contentKeys?.map(String))
  put(
    out,
    'sub_editor',
    manifest.subEditor === undefined
      ? undefined
      : subEditor(manifest.subEditor),
  )
  return out
}

/**
 * 将模块清单列表序列化为服务端模块目录对象。
 * @param modules 已注册的模块清单列表
 */
export function buildModuleCatalog(
  modules: readonly ModuleManifest[],
): CatalogJson {
  const sorted = [...modules].sort((a, b) => (a.type < b.type ? -1 : 1))
  return {
    catalog_version: MODULE_CATALOG_VERSION,
    field_types: docTable(CONFIG_FIELD_TYPE_DOCS),
    binding_data_types: docTable(BINDING_DATA_TYPE_DOCS),
    chrome_keys: CHROME_KEYS.map(chromeKey),
    modules: sorted.map(moduleType),
  }
}

/**
 * 序列化卡片外壳通用键定义。
 * @param spec 外壳键规范项
 */
function chromeKey(spec: (typeof CHROME_KEYS)[number]): CatalogJson {
  const out: CatalogJson = { key: spec.key, type: spec.type }
  put(out, 'values', 'values' in spec ? [...spec.values] : undefined)
  return out
}

/**
 * 将类型说明字典转换为有序条目数组。
 * @param docs 类型到说明文本的映射表
 */
function docTable(docs: Readonly<Record<string, string>>): CatalogValue[] {
  return Object.entries(docs)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([type, doc]) => ({ type, doc }))
}

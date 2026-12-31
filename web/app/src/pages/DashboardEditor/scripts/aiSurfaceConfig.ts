/**
 * @fileoverview 大屏编辑器助手工作面的配置工具，支持读取配置、增删数组项、查询外观键及批量套用样式。
 */
import { assertConfigRemovalSafe } from '@/features/ai/configBindings'
import {
  validateConfigValue,
  validateModuleConfig,
} from '@/features/ai/configValidation'
import { CHROME_KEYS, isChromeKey, styleKeysOf } from '@dt/contracts'
import type { AssistantToolCall, ConfigField } from '@dt/contracts'
import { configDefaults } from '@dt/modules'

import {
  BARE_HIDDEN_KEYS,
  CARD_COMMON_FIELDS,
  CARD_FIELD_GROUPS,
  type CardField,
} from '@/features/dashboard/cardStyleFields'
import { readConfigAt } from '@/features/dashboard/configPath'
import type { SurfaceSnapshot } from '@/features/ai/surfaces'
import type { EditorSurfaceDeps } from './aiSurfaceTypes'

// 配置工具名清单
export const CONFIG_TOOLS = [
  'dashboard.read_config',
  'dashboard.add_config_item',
  'dashboard.remove_config_item',
  'dashboard.chrome_keys',
  'dashboard.apply_style',
] as const

const CARD_STYLE = '__cardStyle' // 模块级卡片外观配置键

/**
 * 执行配置相关工具调用，未识别工具名时返回 null。
 * @param deps 编辑器状态与动作依赖
 * @param call 工具调用请求
 */
export function runConfig(
  deps: EditorSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot | null {
  if (call.name === 'dashboard.read_config') return readConfig(deps, call)
  if (call.name === 'dashboard.add_config_item') return addItem(deps, call)
  if (call.name === 'dashboard.remove_config_item') return dropItem(deps, call)
  if (call.name === 'dashboard.chrome_keys') return chromeKeys()
  if (call.name === 'dashboard.apply_style') return applyStyle(deps, call)
  return null
}

/**
 * 批量套用目标节点的外观外壳与模块观感配置。
 * @param deps 编辑器状态与动作依赖
 * @param call 工具调用请求
 */
function applyStyle(
  deps: EditorSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const node = nodeOf(deps, call)
  const chrome = objectArg(call, 'chrome')
  const config = objectArg(call, 'config')
  const strayChrome = Object.keys(chrome).filter((key) => !isChromeKey(key))
  if (strayChrome.length > 0) {
    throw new Error(
      `外观键不在词汇表里：${strayChrome.join('、')}；` +
        '用 dashboard.chrome_keys 看有哪些',
    )
  }
  const manifest = deps.getManifest(node.moduleType)
  const chromeKeys = Object.keys(chrome)
  if (chromeKeys.length > 0 && manifest !== undefined) {
    if (manifest.chromeConfigurable === false) {
      throw new Error(`${manifest.type} 自绘外壳，统一外观键对它没有效果`)
    }
    const unsupported = manifest.unsupportedChromeKeys ?? []
    const rejected = chromeKeys.filter((key) =>
      unsupported.some((one) => one === key),
    )
    if (rejected.length > 0) {
      throw new Error(
        `${manifest.type} 画不出 ${rejected.join('、')}，写了也看不见`,
      )
    }
  }
  const allowed = new Set(manifest === undefined ? [] : styleKeysOf(manifest))
  const stray = Object.keys(config).filter((key) => !allowed.has(key))
  if (stray.length > 0) {
    throw new Error(
      `${node.moduleType} 没有这些观感键：${stray.join('、')}；` +
        '这套样式多半绑的是别的模块类型，换一条或只套它的外壳',
    )
  }
  for (const field of manifest?.configSchema ?? []) {
    if (Object.hasOwn(config, field.key))
      validateConfigValue(field, config[field.key])
  }
  const next: Record<string, unknown> = { ...node.configJson, ...config }
  validateModuleConfig(manifest, next)
  if (Object.keys(chrome).length === 0) delete next[CARD_STYLE]
  else next[CARD_STYLE] = chrome
  deps.editor.select(node.id)
  deps.editor.flush()
  deps.actions.changeConfig([], next, false)
  return {
    ok: true,
    node_id: node.id,
    module_type: node.moduleType,
    chrome_keys: Object.keys(chrome).length,
    config_keys: Object.keys(config).length,
    note: '外壳整袋换掉了，内芯按键覆盖；用户按一次 Ctrl+Z 整套退回',
  }
}

/**
 * 读取目标节点当前配置、卡片外观及外观支持情况。
 * @param deps 编辑器状态依赖
 * @param call 工具调用请求
 */
function readConfig(
  deps: EditorSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const node = nodeOf(deps, call)
  const manifest = deps.getManifest(node.moduleType)
  const config = { ...node.configJson }
  const chrome = config[CARD_STYLE]
  delete config[CARD_STYLE]
  return {
    node_id: node.id,
    module_type: node.moduleType,
    config,
    content_keys: manifest?.contentKeys ?? [],
    card_style: chrome ?? {},
    chrome_configurable: manifest?.chromeConfigurable !== false,
    unsupported_chrome_keys: manifest?.unsupportedChromeKeys ?? [],
    note:
      '`config` 里没有的键 = 没配过，渲染时用模块清单里的 default。' +
      '外观在 card_style，改它用 set_config 的 __cardStyle 路径。',
  }
}

/**
 * 向目标节点的数组配置字段末尾追加一项。
 * @param deps 编辑器状态与动作依赖
 * @param call 工具调用请求
 */
function addItem(
  deps: EditorSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const node = nodeOf(deps, call)
  const field = arrayFieldOf(deps, call, node.moduleType)
  const rows = rowsOf(node.configJson, field)
  const seeded = {
    ...configDefaults(field.itemSchema ?? []),
    ...objectArg(call, 'values'),
  }
  const max = field.maxItems ?? Number.MAX_SAFE_INTEGER
  if (rows.length >= max) {
    throw new Error(`${field.label} 最多 ${max} 项，加不上了`)
  }
  validateConfigValue(field, [...rows, seeded])
  write(deps, node.id, field.key, [...rows, seeded])
  return {
    ok: true,
    node_id: node.id,
    field: field.key,
    index: rows.length,
    item: seeded,
    note: '用 dashboard.read_bindings 重读实际槽键与实体；配置数组不一定对应数据行。',
  }
}

/**
 * 从目标节点的数组配置字段删除指定索引项。
 * @param deps 编辑器状态与动作依赖
 * @param call 工具调用请求
 */
function dropItem(
  deps: EditorSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const node = nodeOf(deps, call)
  const field = arrayFieldOf(deps, call, node.moduleType)
  const rows = rowsOf(node.configJson, field)
  const index = intArg(call, 'index')
  if (index < 0 || index >= rows.length) {
    throw new Error(`${field.key} 只有 ${rows.length} 项，没有第 ${index} 项`)
  }
  const min = field.minItems ?? 0
  if (rows.length <= min) {
    throw new Error(`${field.label} 至少要 ${min} 项，删不得`)
  }
  const remaining = rows.filter((_row, at) => at !== index)
  assertConfigRemovalSafe(
    deps.getManifest(node.moduleType),
    node,
    { ...node.configJson, [field.key]: remaining },
    index,
  )
  write(deps, node.id, field.key, remaining)
  return {
    ok: true,
    node_id: node.id,
    field: field.key,
    removed_index: index,
    note: '已删除配置项；用 dashboard.read_bindings 核对剩余实体与绑定。',
  }
}

/**
 * 将外观字段声明转换为面板说明项。
 * @param field 外观字段声明
 * @param group 字段所属分组名称
 */
function docOf(field: CardField, group: string): [string, SurfaceSnapshot] {
  return [
    field.key,
    {
      label: field.label,
      group,
      platform_default:
        field.placeholder ?? (field.defaultOn === true ? '开' : undefined),
      hint: field.hint,
      help: field.help,
      range: field.range,
    },
  ]
}

// 外观键到面板说明项的映射表
const CHROME_DOCS = new Map<string, SurfaceSnapshot>([
  ...CARD_COMMON_FIELDS.map((field) => docOf(field, '常用')),
  ...CARD_FIELD_GROUPS.flatMap((group) =>
    group.fields.map((field) => docOf(field, group.label)),
  ),
])

/** 返回卡片外观可用键清单及其面板中文名、分组和默认值说明。 */
function chromeKeys(): SurfaceSnapshot {
  return {
    keys: CHROME_KEYS.map((spec) => ({
      key: spec.key,
      type: spec.type,
      values: 'values' in spec ? spec.values : undefined,
      ...(CHROME_DOCS.get(spec.key) ?? {}),
    })),
    bare_ignores: [...BARE_HIDDEN_KEYS],
    note:
      '单个节点写在 set_config 的 `["__cardStyle","<键>"]` 路径上，' +
      '整套用 apply_style，整屏缺省用 set_page_style。' +
      '⚠ 「键不存在 = 未设置」——要恢复缺省就把值设成 null 删掉这个键，' +
      '不要写一个你以为的默认值进去。' +
      '⚠ 个别模块还会自己拒收其中几个键，那一份在 read_config 的 ' +
      '`unsupported_chrome_keys` 里。',
  }
}

/**
 * 选中目标节点并写入校验后的数组配置字段值。
 * @param deps 编辑器状态与动作依赖
 * @param nodeId 目标节点 ID
 * @param key 配置字段键名
 * @param rows 写入后的数组项列表
 */
function write(
  deps: EditorSurfaceDeps,
  nodeId: string,
  key: string,
  rows: readonly unknown[],
): void {
  deps.editor.select(nodeId)
  deps.editor.flush()
  const node = deps.editor.nodes.value.find((one) => one.id === nodeId)
  if (node !== undefined)
    validateModuleConfig(deps.getManifest(node.moduleType), {
      ...node.configJson,
      [key]: rows,
    })
  deps.actions.changeConfig([key], rows, false)
}

/**
 * 解析并校验调用参数指定的数组配置字段声明。
 * @param deps 编辑器状态依赖
 * @param call 工具调用请求
 * @param moduleType 节点模块类型
 */
function arrayFieldOf(
  deps: EditorSurfaceDeps,
  call: AssistantToolCall,
  moduleType: string,
): ConfigField {
  const key = textArg(call, 'field')
  const manifest = deps.getManifest(moduleType)
  const field = manifest?.configSchema.find((one) => one.key === key)
  if (field === undefined) {
    throw new Error(`${moduleType} 没有 ${key} 这个配置字段`)
  }
  if (field.type !== 'array') {
    throw new Error(`${key} 不是数组字段，改它用 dashboard.set_config`)
  }
  return field
}

/**
 * 读取指定数组配置字段当前的项列表副本。
 * @param config 节点配置对象
 * @param field 数组配置字段声明
 */
function rowsOf(
  config: Record<string, unknown>,
  field: ConfigField,
): unknown[] {
  const given = readConfigAt(config, [field.key]) ?? field.default
  if (!Array.isArray(given)) return []
  const rows: unknown[] = given
  return [...rows]
}

/**
 * 根据调用参数查找目标画布节点。
 * @param deps 编辑器状态依赖
 * @param call 工具调用请求
 */
function nodeOf(deps: EditorSurfaceDeps, call: AssistantToolCall) {
  const nodeId = textArg(call, 'node_id')
  const node = deps.editor.nodes.value.find((one) => one.id === nodeId)
  if (node === undefined) throw new Error(`画布上没有 ${nodeId} 这个节点`)
  return node
}

/**
 * 读取可选的对象参数，缺失或类型不匹配时返回空对象。
 * @param call 工具调用请求
 * @param name 参数名称
 */
function objectArg(
  call: AssistantToolCall,
  name: string,
): Record<string, unknown> {
  const given = call.arguments[name]
  if (typeof given !== 'object' || given === null || Array.isArray(given)) {
    return {}
  }
  return { ...given }
}

/**
 * 读取必填的整数参数。
 * @param call 工具调用请求
 * @param name 参数名称
 */
function intArg(call: AssistantToolCall, name: string): number {
  const given = call.arguments[name]
  if (typeof given !== 'number' || !Number.isInteger(given)) {
    throw new Error(`${call.name} 的 ${name} 必须是整数`)
  }
  return given
}

/**
 * 读取必填的非空字符串参数。
 * @param call 工具调用请求
 * @param name 参数名称
 */
function textArg(call: AssistantToolCall, name: string): string {
  const given = call.arguments[name]
  if (typeof given !== 'string' || given === '') {
    throw new Error(`${call.name} 少了参数 ${name}`)
  }
  return given
}

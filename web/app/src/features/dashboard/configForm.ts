/** @fileoverview 属性面板的纯逻辑规则，负责字段条件可见性判定、分组、布局宽度判断与预设匹配。 */
import type {
  ConfigField,
  ConfigFieldCondition,
  ConfigPreset,
} from '@dt/contracts'
import type { ComputedRef, InjectionKey } from 'vue'

/** 当前表单对应的模块定义及各选中节点的有效配置。 */
export interface ConfigFormRoot {
  schema: readonly ConfigField[]
  configs: readonly Record<string, unknown>[]
}

// 注入顶层配置表单上下文的键
export const CONFIG_FORM_ROOT: InjectionKey<ComputedRef<ConfigFormRoot>> =
  Symbol('dashboard-config-form-root')

/** 属性面板中的字段分组。 */
export interface ConfigGroup {
  title: string
  fields: readonly ConfigField[]
}

// 适合半宽展示的基础输入字段类型集合
const SHORT_INPUTS: ReadonlySet<ConfigField['type']> = new Set([
  'number',
  'range',
  'enum',
  'boolean',
  'color',
])

const MAX_FORM_DEPTH = 3 // 表单递归渲染最大深度

/**
 * 判断复合字段是否超过递归深度上限而改用 JSON 编辑器。
 * @param field 字段声明
 * @param depth 当前嵌套深度
 */
export function usesJsonConfigInput(
  field: ConfigField,
  depth: number,
): boolean {
  return (
    depth >= MAX_FORM_DEPTH &&
    (field.itemSchema !== undefined || field.fields !== undefined)
  )
}

/**
 * 判断字段在属性面板中是否独占整行。
 * @param field 字段声明
 */
export function isWideConfigField(field: ConfigField): boolean {
  if (field.type === 'string') return field.span !== 'half'
  return field.span === 'full' || !SHORT_INPUTS.has(field.type)
}

const DEFAULT_GROUP = '基础' // 未声明分组时的默认分组名

/**
 * 判断针对顶层作用域的条件在全部选中模块上是否成立。
 * @param condition 字段显示条件
 * @param root 顶层表单上下文
 */
function matchesRoot(
  condition: ConfigFieldCondition,
  root: ConfigFormRoot,
): boolean {
  const parent = root.schema.find((item) => item.key === condition.key)
  return (
    parent !== undefined &&
    root.configs.length > 0 &&
    root.configs.every(
      (values) =>
        condition.in.includes(values[condition.key]) &&
        isFieldVisible(parent, values, root.schema),
    )
  )
}

/**
 * 判断字段在当前配置下是否可见（含链式条件与环检测）。
 * @param field 字段声明
 * @param config 已补全缺省的配置
 * @param schema 同级字段声明列表
 * @param root 顶层表单上下文
 */
export function isFieldVisible(
  field: ConfigField,
  config: Record<string, unknown>,
  schema: readonly ConfigField[] = [],
  root?: ConfigFormRoot,
): boolean {
  if (field.when === undefined) return true
  const byKey = new Map(schema.map((one) => [one.key, one]))
  const seen = new Set<string>([field.key])
  let current: ConfigField | undefined = field
  while (current?.when !== undefined) {
    const condition = current.when
    if (condition.scope === 'root' && root) {
      return matchesRoot(condition, root)
    }
    if (!condition.in.includes(config[condition.key])) return false
    if (seen.has(condition.key)) return true
    seen.add(condition.key)
    current = byKey.get(condition.key)
  }
  return true
}

/**
 * 筛选当前可见字段并按声明顺序分组。
 * @param schema 模块配置字段声明列表
 * @param config 已补全缺省的配置
 * @param root 顶层表单上下文
 */
export function formGroups(
  schema: readonly ConfigField[],
  config: Record<string, unknown>,
  root?: ConfigFormRoot,
): ConfigGroup[] {
  const groups: ConfigGroup[] = []
  const byTitle = new Map<string, ConfigField[]>()
  for (const field of schema) {
    if (!isFieldVisible(field, config, schema, root)) continue
    const title = field.group ?? DEFAULT_GROUP
    const bucket = byTitle.get(title)
    if (bucket === undefined) {
      const created: ConfigField[] = [field]
      byTitle.set(title, created)
      groups.push({ title, fields: created })
    } else {
      bucket.push(field)
    }
  }
  return groups
}

/**
 * 计算当前有效配置命中的预设标识集合（按预设键子集匹配）。
 * @param presets 预设声明列表
 * @param resolved 已补全缺省的配置
 */
export function activePresetIds(
  presets: readonly ConfigPreset[],
  resolved: Record<string, unknown>,
): Set<string> {
  /**
   * 判断单个预设的所有配置项是否均与当前配置相等。
   * @param preset 预设声明
   */
  const matches = (preset: ConfigPreset): boolean =>
    Object.entries(preset.config).every(
      ([key, value]) => JSON.stringify(resolved[key]) === JSON.stringify(value),
    )
  return new Set(presets.filter(matches).map((preset) => preset.id))
}

/**
 * 生成预设的提示说明文本，涉及内容键时追加覆盖风险提醒。
 * @param preset 预设声明
 * @param contentKeys 会影响内容或数据规则的配置键列表
 */
export function presetHelp(
  preset: ConfigPreset,
  contentKeys: readonly string[],
): string | undefined {
  const changesContent = Object.keys(preset.config).some((key) =>
    contentKeys.includes(key),
  )
  const warning = changesContent ? '该预设会覆盖当前内容或数据规则。' : ''
  const text = [preset.hint ?? '', warning]
    .filter((part) => part !== '')
    .join(' ')
  return text === '' ? undefined : text
}

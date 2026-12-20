/** @fileoverview 完整参数文档解析与 Schema 字段展示。 */
import type { ModelingConfiguration } from '@dt/contracts'

/**
 * 若输入值为普通对象则返回浅拷贝记录，否则返回 null。
 * @param value 待检查的值
 */
export function objectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

/**
 * 解析并校验完整模型配置 JSON 文本。
 * @param text 待解析的配置 JSON 文本
 */
export function parseConfiguration(text: string): {
  value: ModelingConfiguration | null
  error: string
} {
  try {
    const parsed: unknown = JSON.parse(text)
    const document = objectOf(parsed)
    const nodes = objectOf(document?.['nodes'])
    if (!nodes || Object.keys(document ?? {}).some((key) => key !== 'nodes'))
      return { value: null, error: '配置必须是仅含 nodes 的对象' }
    const entries: [string, Record<string, unknown>][] = []
    for (const [id, config] of Object.entries(nodes)) {
      const node = objectOf(config)
      if (!node) return { value: null, error: `${id} 的参数必须是对象` }
      entries.push([id, node])
    }
    return { value: { nodes: Object.fromEntries(entries) }, error: '' }
  } catch {
    return { value: null, error: 'JSON 格式不完整，请检查引号、逗号与括号' }
  }
}

/** 表单展示用的参数字段描述。 */
export interface ParameterField {
  key: string
  label: string
  hint: string
  kind: 'string' | 'number' | 'boolean' | 'select' | 'json'
  options: { value: string; label: string }[]
  required: boolean
}

/**
 * 将算子配置 JSON Schema 转换为表单字段描述列表。
 * @param schema 算子配置 JSON Schema 对象
 */
export function parameterFields(
  schema: Record<string, unknown>,
): ParameterField[] {
  const properties = objectOf(schema['properties']) ?? {}
  const required = Array.isArray(schema['required']) ? schema['required'] : []
  return Object.entries(properties).map(([key, raw]) => {
    const field = resolveField(schema, objectOf(raw) ?? {})
    const alternatives = Array.isArray(field['anyOf']) ? field['anyOf'] : []
    const scalar =
      alternatives
        .map((value) => resolveField(schema, objectOf(value) ?? {}))
        .find((item) => item['type'] !== 'null') ?? field
    const choices = Array.isArray(scalar['enum'])
      ? scalar['enum'].filter(
          (item): item is string => typeof item === 'string',
        )
      : []
    const type = scalar['type']
    const kind = fieldKind(type, choices.length > 0)
    return {
      key,
      label: typeof field['title'] === 'string' ? field['title'] : key,
      hint:
        typeof field['description'] === 'string' ? field['description'] : '',
      kind,
      options: choices.map((value) => ({ value, label: value })),
      required: required.includes(key),
    }
  })
}

/**
 * 解析字段中的本地 Schema 引用并合并属性定义。
 * @param schema 完整的 JSON Schema 文档
 * @param field 待解析的字段 Schema 对象
 */
function resolveField(
  schema: Record<string, unknown>,
  field: Record<string, unknown>,
): Record<string, unknown> {
  const reference = field['$ref']
  if (typeof reference !== 'string' || !reference.startsWith('#/')) return field
  let target: unknown = schema
  for (const part of reference.slice(2).split('/')) {
    target = objectOf(target)?.[part.replace(/~1/g, '/').replace(/~0/g, '~')]
  }
  return { ...objectOf(target), ...field }
}

/**
 * 根据 Schema 类型与是否存在枚举选项确定字段控件类型。
 * @param type Schema 类型值
 * @param hasChoices 是否存在可选枚举值
 */
function fieldKind(type: unknown, hasChoices: boolean): ParameterField['kind'] {
  if (hasChoices) return 'select'
  if (type === 'number' || type === 'integer') return 'number'
  if (type === 'string' || type === 'boolean') return type
  return 'json'
}

/** @fileoverview OPC UA 待重启生效字段的展示名称转换与提示文案拼接工具。 */

// 字段名对应的中文展示文案
const LABELS: Record<string, string> = {
  name: '实例名称',
  endpoint_path: '端点路径',
  namespace_uri: '命名空间 URI',
  security_policies: '安全策略',
  is_anonymous_allowed: '匿名访问',
  port: '端口',
  browse_name: 'BrowseName',
  data_type: '数据类型',
  access_level: '访问级别',
  initial_value: '初值',
  description: '描述',
}

// 修改后需要重启实例才能生效的字段列表
export const INSTANCE_RESTART_FIELDS: readonly string[] = [
  'name',
  'endpoint_path',
  'namespace_uri',
  'security_policies',
  'is_anonymous_allowed',
]

/**
 * 将单个字段名转换为展示文案，未知字段保留原值。
 * @param field 字段名
 */
export function pendingFieldLabel(field: string): string {
  return LABELS[field] ?? field
}

/**
 * 将多个字段名转换为展示文案列表。
 * @param fields 字段名列表
 */
export function pendingFieldLabels(fields: readonly string[]): string[] {
  return fields.map(pendingFieldLabel)
}

/**
 * 生成待重启生效字段的汇总提示文案。
 * @param fields 待重启生效的字段名列表
 */
export function pendingSummary(fields: readonly string[]): string {
  if (fields.length === 0) return ''
  return `${pendingFieldLabels(fields).join('、')} 已保存，重启实例后生效`
}

/** @fileoverview 报告模板文档结构校验、规范化与初始值构造。 */
import type {
  ReportBody,
  ReportDocument,
  ReportTemplate,
  ReportTemplateUpdate,
} from '@dt/contracts'

export const REPORT_CODE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/ // 模板与来源编码校验规则

/**
 * 判断值是否为普通对象记录。
 * @param value 待校验值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 将未知输入校验并转换为报告文档节点。
 * @param value 待转换的节点数据
 */
export function documentFrom(value: unknown): ReportDocument {
  if (!isRecord(value) || typeof value['type'] !== 'string')
    throw new Error('文档结构无效')
  const node: ReportDocument = { type: value['type'] }
  if (typeof value['text'] === 'string') node.text = value['text']
  if (isRecord(value['attrs'])) node.attrs = value['attrs']
  if (Array.isArray(value['content']))
    node.content = value['content'].map((child: unknown) => documentFrom(child))
  if (Array.isArray(value['marks'])) node.marks = value['marks'].map(markFrom)
  return node
}

/**
 * 将未知输入校验并转换为文档标记。
 * @param value 待转换的标记数据
 */
function markFrom(
  value: unknown,
): NonNullable<ReportDocument['marks']>[number] {
  const parsed = documentFrom(value)
  return { type: parsed.type, ...(parsed.attrs ? { attrs: parsed.attrs } : {}) }
}

/**
 * 生成报告文档的规范化文本，用于忽略格式差异的内容比较。
 * @param value 文档或节点数据
 */
export function canonicalDocument(value: unknown): string {
  return JSON.stringify(canonicalValue(value))
}

/**
 * 判断属性值在规范化文档比较中是否应被忽略。
 * @param key 属性键名
 * @param item 属性值
 */
function isIgnoredCanonicalField(key: string, item: unknown): boolean {
  return (
    item === null ||
    item === undefined ||
    (key === 'marks' && Array.isArray(item) && item.length === 0)
  )
}

/**
 * 递归规范化文档值。
 * @param value 待处理的值
 */
function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value).sort()) {
    const item = value[key]
    if (isIgnoredCanonicalField(key, item)) continue
    out[key] = canonicalValue(item)
  }
  return out
}

/**
 * 在不整树序列化的前提下比较两份报告文档在规范化语义下是否等价。
 * @param left 左侧文档或节点值
 * @param right 右侧文档或节点值
 */
export function sameCanonicalDocument(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false
    for (let index = 0; index < left.length; index += 1) {
      if (!sameCanonicalDocument(left[index], right[index])) return false
    }
    return true
  }
  if (!isRecord(left) || !isRecord(right)) return false
  const leftKeys = Object.keys(left).filter(
    (key) => !isIgnoredCanonicalField(key, left[key]),
  )
  const rightKeys = Object.keys(right).filter(
    (key) => !isIgnoredCanonicalField(key, right[key]),
  )
  if (leftKeys.length !== rightKeys.length) return false
  for (const key of leftKeys) {
    if (!Object.prototype.hasOwnProperty.call(right, key)) return false
    if (!sameCanonicalDocument(left[key], right[key])) return false
  }
  return true
}

/**
 * 构造空白报告模板内容。
 * @param name 模板名称
 * @param description 模板说明
 */
export function blankReport(name = '新报告', description = ''): ReportBody {
  return {
    name,
    granularity: 'month',
    is_enabled: true,
    description,
    metrics: [],
    api_sources: [],
    collect_sources: [],
    page_json: {},
    doc_json: { type: 'doc', content: [{ type: 'paragraph', content: [] }] },
  }
}

/**
 * 从已有报告模板提取可编辑的草稿内容。
 * @param template 报告模板
 */
export function reportDraft(template: ReportTemplate): ReportBody {
  return {
    name: template.name,
    description: template.description,
    granularity: template.granularity,
    is_enabled: template.is_enabled,
    metrics: template.metrics,
    api_sources: template.api_sources ?? [],
    collect_sources: template.collect_sources ?? [],
    page_json: template.page_json,
    doc_json: template.doc_json,
  }
}

/**
 * 组装带版本校验的报告模板更新请求。
 * @param body 报告内容
 * @param version 期望版本号
 */
export function reportUpdate(
  body: ReportBody,
  version: number,
): ReportTemplateUpdate {
  return { ...body, expected_version: version }
}

// 报告周期选项列表
export const GRANULARITIES = [
  { value: 'day', label: '日报' },
  { value: 'month', label: '月报' },
  { value: 'quarter', label: '季报' },
  { value: 'year', label: '年报' },
]

/**
 * 获取周期代码对应的中文标签；未知代码原样返回。
 * @param value 周期代码
 */
export function granularityLabel(value: string): string {
  return GRANULARITIES.find((item) => item.value === value)?.label ?? value
}

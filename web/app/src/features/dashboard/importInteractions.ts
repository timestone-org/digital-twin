/** @fileoverview 导入包里需要确认的本屏联动引用及各自涉及的规则。 */
import type { DashboardExportPayload, DtSelectOption } from '@dt/contracts'
import { getModule } from '@dt/modules'
import { isRecord } from '@/api/dashboardWire'
import { INTERACTIONS_CHROME_KEY } from './interactionRules'
import { nodeLabelOf } from './nodeLabel'

/** 导入包中联动引用的核对结果。 */
export interface ImportInteractionReview {
  options: DtSelectOption[]
  references: { value: string; uses: string[] }[]
  problems: string[]
}

const visibilityRoles: ReadonlyMap<unknown, string> = new Map([
  ['show', '显示目标'],
  ['hide', '隐藏目标'],
  ['toggle', '切换显隐目标'],
])

/** 联动引用校验上下文。 */
interface Inspection {
  check: (value: unknown, location: string) => void
  problems: Set<string>
}

/**
 * 判断字符串是否符合运行时 UUID 标识格式。
 * @param value 待检查的标识字符串
 */
function isRuntimeId(value: string): boolean {
  const hex = value
    .replaceAll('urn:', '')
    .replaceAll('uuid:', '')
    .replace(/^[{}]+|[{}]+$/g, '')
    .replaceAll('-', '')
  return hex.length === 32 && /^(?:0x_?)?[a-f0-9]+(?:_[a-f0-9]+)*$/i.test(hex)
}

/**
 * 生成导入包中唯一节点的下拉选项列表。
 * @param payload 大屏导出载荷
 */
function nodeOptions(payload: DashboardExportPayload): DtSelectOption[] {
  const counts = new Map<string, number>()
  for (const { clientKey } of payload.nodes)
    counts.set(clientKey, (counts.get(clientKey) ?? 0) + 1)
  return payload.nodes
    .filter((node) => counts.get(node.clientKey) === 1)
    .map((node) => ({
      value: node.clientKey,
      label: `${nodeLabelOf(node, getModule)} · ${node.clientKey}`,
    }))
}

/**
 * 校验目标列表中的每个本屏节点引用。
 * @param targets 待校验的目标列表
 * @param label 当前引用位置的描述文本
 * @param inspection 校验回调与问题集合
 */
function inspectTargets(
  targets: unknown,
  label: string,
  inspection: Inspection,
): void {
  if (!Array.isArray(targets)) {
    inspection.problems.add(`${label}：目标列表格式无效`)
    return
  }
  for (const target of targets) inspection.check(target, label)
}

/**
 * 校验联动动作中属于本屏节点的引用字段。
 * @param action 联动动作对象
 * @param rule 所属规则的描述文本
 * @param inspection 校验回调与问题集合
 */
function inspectAction(
  action: Record<string, unknown>,
  rule: string,
  inspection: Inspection,
): void {
  const role = visibilityRoles.get(action.type)
  if (role !== undefined) {
    inspectTargets(action.targets, `${rule} · ${role}`, inspection)
    return
  }
  if (action.type === 'openModal')
    inspection.check(action.target, `${rule} · 弹窗目标`)
  if (action.type !== 'setActive') return
  if (!Array.isArray(action.groups)) {
    inspection.problems.add(`${rule}：激活组列表格式无效`)
    return
  }
  action.groups.forEach((group: unknown, index: number) => {
    inspectTargets(
      isRecord(group) ? group.targets : undefined,
      `${rule} · 第 ${index + 1} 个激活组`,
      inspection,
    )
  })
}

/**
 * 校验整份联动规则列表中的节点引用。
 * @param rules 待校验的联动规则数据
 * @param inspection 校验回调与问题集合
 */
function inspectRules(rules: unknown, inspection: Inspection): void {
  if (!Array.isArray(rules)) {
    if (rules !== undefined) inspection.problems.add('联动规则必须是列表')
    return
  }
  rules.forEach((raw: unknown, index: number) => {
    const rule = `规则 ${index + 1}`
    if (!isRecord(raw)) {
      inspection.problems.add(`${rule}：规则格式无效`)
      return
    }
    const name =
      rule +
      (typeof raw.id === 'string' && raw.id !== '' ? `（${raw.id}）` : '')
    if ('source' in raw)
      inspection.check(
        isRecord(raw.source) ? raw.source.nodeId : undefined,
        `${name} · 触发节点`,
      )
    if (isRecord(raw.action)) inspectAction(raw.action, name, inspection)
  })
}

/**
 * 汇总导入包中需要确认的联动引用及其用途与格式问题。
 * @param payload 大屏导出载荷
 */
export function inspectImportInteractions(
  payload: DashboardExportPayload,
): ImportInteractionReview {
  const options = nodeOptions(payload)
  const keys = new Set(options.map((item) => item.value))
  const uses = new Map<string, Set<string>>()
  const problems = new Set<string>()
  /**
   * 校验单个节点引用并记录待确认的外部或运行时引用。
   * @param value 待校验的节点引用值
   * @param location 引用所在位置的描述文本
   */
  const check: Inspection['check'] = (value, location) => {
    if (typeof value === 'string') {
      if (keys.has(value) && !isRuntimeId(value)) return
      const places = uses.get(value) ?? new Set<string>()
      places.add(location)
      uses.set(value, places)
    } else if (
      !isRecord(value) ||
      Object.keys(value).length !== 1 ||
      typeof value.client_key !== 'string' ||
      !keys.has(value.client_key)
    ) {
      problems.add(`${location}：节点标记无效或没有唯一对应的包内节点`)
    }
  }
  inspectRules(payload.chromeJson[INTERACTIONS_CHROME_KEY], { check, problems })
  return {
    options,
    references: Array.from(uses, ([value, places]) => ({
      value,
      uses: [...places],
    })),
    problems: [...problems],
  }
}

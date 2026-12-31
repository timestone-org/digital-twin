/**
 * @fileoverview 大屏编辑器助手工作面的联动工具，支持读取、写入、删除联动规则及设置节点初始显隐。
 */
import type {
  AssistantToolCall,
  DashboardNodePayload,
  InteractionAction,
  InteractionEventName,
  InteractionRule,
} from '@dt/contracts'
import { INTERACTION_EVENTS } from '@dt/contracts'

import { newClientUuid } from '@/api/idempotency'
import { parseInteractionAction } from '@/features/dashboard/interactionRules'
import { nodeLabelOf } from '@/features/dashboard/nodeLabel'
import type { SurfaceSnapshot } from '@/features/ai/surfaces'
import {
  isEventName,
  isInteractiveSource,
  ruleSummary,
  supportedEventsOf,
} from './interactionOptions'
import type { MetaSurfaceDeps } from './aiSurfaceTypes'

// 联动工具名清单
export const INTERACTION_TOOLS = [
  'dashboard.read_interactions',
  'dashboard.write_interaction',
  'dashboard.remove_interaction',
  'dashboard.set_visible',
] as const

const NO_UNDO = '联动规则不在撤销栈上，用户按 Ctrl+Z 退不回这一步；改完说给他听' // 联动变更不可撤销提示

/**
 * 执行联动相关工具调用，未识别工具名时返回 null。
 * @param deps 元数据面工具依赖
 * @param call 工具调用请求
 */
export function runInteraction(
  deps: MetaSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot | null {
  if (call.name === 'dashboard.read_interactions') return readRules(deps)
  if (call.name === 'dashboard.write_interaction') return writeRule(deps, call)
  if (call.name === 'dashboard.remove_interaction') return dropRule(deps, call)
  if (call.name === 'dashboard.set_visible') return setVisible(deps, call)
  return null
}

/**
 * 读取当前联动规则列表与可作为触发源的节点清单。
 * @param deps 元数据面工具依赖
 */
function readRules(deps: MetaSurfaceDeps): SurfaceSnapshot {
  const labelOf = labelReader(deps)
  return {
    rules: deps.chrome.rules.value.map((rule) => ({
      rule_id: rule.id,
      source_node_id: rule.source.nodeId,
      event: rule.source.event,
      action: rule.action,
      summary: ruleSummary(rule, labelOf),
      problems: problemsOf(deps, rule),
    })),
    sources: deps.editor.nodes.value
      .filter((node) => isInteractiveSource(node, deps.getManifest))
      .map((node) => ({
        node_id: node.id,
        label: nodeLabelOf(node, deps.getManifest),
        module_type: node.moduleType,
        events: [...supportedEventsOf(deps.getManifest(node.moduleType))],
      })),
    note:
      '`sources` 之外的画布节点当触发源配了也永远不触发，它们只能当目标。' +
      '`problems` 非空的那几条现在就是哑的，先修它再加新的。',
  }
}

/**
 * 新增或更新一条联动规则。
 * @param deps 元数据面工具依赖
 * @param call 工具调用请求
 */
function writeRule(
  deps: MetaSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const rules = deps.chrome.rules.value
  const ruleId = optionalText(call, 'rule_id')
  const at = ruleId === null ? -1 : rules.findIndex((one) => one.id === ruleId)
  if (ruleId !== null && at < 0) {
    throw new Error(`没有 ${ruleId} 这条联动规则，先读一次规则表`)
  }
  const source = nodeOf(deps, textArg(call, 'source_node_id'))
  const event = eventOf(deps, call, source)
  const action = actionOf(deps, call)
  const rule: InteractionRule = {
    id: ruleId ?? newClientUuid(),
    source: { nodeId: source.id, event },
    action,
  }
  deps.editor.select(source.id)
  deps.editor.flush()
  deps.chrome.setInteractions(
    at < 0 ? [...rules, rule] : rules.map((one, i) => (i === at ? rule : one)),
  )
  return {
    ok: true,
    rule_id: rule.id,
    is_new: at < 0,
    summary: ruleSummary(rule, labelReader(deps)),
    warnings: warningsOf(deps, action),
    note: NO_UNDO,
  }
}

/**
 * 删除指定联动规则并返回被删除的规则内容。
 * @param deps 元数据面工具依赖
 * @param call 工具调用请求
 */
function dropRule(
  deps: MetaSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const rules = deps.chrome.rules.value
  const ruleId = textArg(call, 'rule_id')
  const found = rules.find((one) => one.id === ruleId)
  if (found === undefined) {
    throw new Error(`没有 ${ruleId} 这条联动规则，先读一次规则表`)
  }
  deps.chrome.setInteractions(rules.filter((one) => one.id !== ruleId))
  return {
    ok: true,
    removed: {
      rule_id: found.id,
      source_node_id: found.source.nodeId,
      event: found.source.event,
      action: found.action,
    },
    note: `${NO_UNDO}；用户反悔就照 removed 原样再写一次`,
  }
}

/**
 * 设置画布节点的初始显隐状态。
 * @param deps 元数据面工具依赖
 * @param call 工具调用请求
 */
function setVisible(
  deps: MetaSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const node = nodeOf(deps, textArg(call, 'node_id'))
  const isVisible = boolArg(call, 'is_visible')
  deps.editor.select(node.id)
  deps.editor.flush()
  deps.actions.toggleVisible(node.id, isVisible)
  return {
    ok: true,
    node_id: node.id,
    is_visible: isVisible,
    note: '这一步在撤销栈上；联动只改运行时显隐，落库的初始值仍是这一格',
  }
}

/**
 * 检查单条联动规则中存在的失效问题列表。
 * @param deps 元数据面工具依赖
 * @param rule 待检查的联动规则
 */
function problemsOf(
  deps: MetaSurfaceDeps,
  rule: InteractionRule,
): readonly string[] {
  const found: string[] = []
  const source = deps.editor.nodes.value.find(
    (one) => one.id === rule.source.nodeId,
  )
  if (source === undefined) return ['源节点已被删，这条规则永远不触发']
  if (!isInteractiveSource(source, deps.getManifest)) {
    found.push('源模块既不整块可点也不上抛交互事件，这条规则永远不触发')
  } else if (
    !supportedEventsOf(deps.getManifest(source.moduleType)).includes(
      rule.source.event,
    )
  ) {
    found.push(`源模块发不出「${rule.source.event}」事件`)
  }
  const missing = missingTargets(deps, rule.action)
  if (missing.length > 0) found.push(`目标节点已被删：${missing.join('、')}`)
  return found
}

/**
 * 返回动作引用但当前画布中已不存在的节点 ID 列表。
 * @param deps 元数据面工具依赖
 * @param action 联动动作定义
 */
function missingTargets(
  deps: MetaSurfaceDeps,
  action: InteractionAction,
): readonly string[] {
  const known = new Set(deps.editor.nodes.value.map((one) => one.id))
  return nodeTargetsOf(action).filter((id) => !known.has(id))
}

/**
 * 提取联动动作所引用的画布节点 ID 列表。
 * @param action 联动动作定义
 */
function nodeTargetsOf(action: InteractionAction): readonly string[] {
  if (action.type === 'openModal') return [action.target]
  if (action.type === 'setActive') {
    return action.groups.flatMap((group) => group.targets)
  }
  if (
    action.type === 'show' ||
    action.type === 'hide' ||
    action.type === 'toggle'
  ) {
    return action.targets
  }
  return []
}

/**
 * 生成针对联动动作的非阻断提醒列表。
 * @param deps 元数据面工具依赖
 * @param action 联动动作定义
 */
function warningsOf(
  deps: MetaSurfaceDeps,
  action: InteractionAction,
): readonly string[] {
  if (action.type !== 'openModal') return []
  const target = deps.editor.nodes.value.find((one) => one.id === action.target)
  if (target === undefined || target.isVisible === false) return []
  return [
    `弹窗内容节点「${nodeLabelOf(target, deps.getManifest)}」此刻在屏上可见，` +
      '弹窗与画布会各画一份；用 dashboard.set_visible 把它设成初始隐藏',
  ]
}

/**
 * 解析并校验触发源支持的交互事件名称。
 * @param deps 元数据面工具依赖
 * @param call 工具调用请求
 * @param source 触发源画布节点
 */
function eventOf(
  deps: MetaSurfaceDeps,
  call: AssistantToolCall,
  source: DashboardNodePayload,
): InteractionEventName {
  const raw = textArg(call, 'event')
  if (!isEventName(raw)) {
    throw new Error(
      `没有 ${raw} 这个事件，只有 ${INTERACTION_EVENTS.join('、')}`,
    )
  }
  if (!isInteractiveSource(source, deps.getManifest)) {
    throw new Error(
      `${nodeLabelOf(source, deps.getManifest)} 不会上抛交互事件，` +
        '它只能当目标；能当触发源的那几个见 dashboard.read_interactions',
    )
  }
  const supported = supportedEventsOf(deps.getManifest(source.moduleType))
  if (!supported.includes(raw)) {
    throw new Error(
      `${nodeLabelOf(source, deps.getManifest)} 发不出「${raw}」，` +
        `它只发 ${supported.join('、')}；配了永远不触发`,
    )
  }
  return raw
}

/**
 * 解析并校验联动动作定义及其引用目标。
 * @param deps 元数据面工具依赖
 * @param call 工具调用请求
 */
function actionOf(
  deps: MetaSurfaceDeps,
  call: AssistantToolCall,
): InteractionAction {
  const parsed = parseInteractionAction(call.arguments.action)
  if (parsed === null) {
    throw new Error(
      'action 的形状不对：show/hide/toggle 要 targets 数组、' +
        'setActive 要 groups、openModal 与 navigate 要 target、' +
        'navigateByValue 要 routes、closeModal 只要 type',
    )
  }
  checkAction(deps, parsed)
  return parsed
}

/**
 * 校验不同类型联动动作的字段完整性与目标有效性。
 * @param deps 元数据面工具依赖
 * @param action 待校验的联动动作
 */
function checkAction(deps: MetaSurfaceDeps, action: InteractionAction): void {
  if (action.type === 'closeModal') return
  if (action.type === 'openModal') {
    checkNodes(deps, [action.target])
    return
  }
  if (action.type === 'setActive') {
    checkValues(
      action.groups.map((group) => group.value),
      '互斥切换组',
    )
    checkNodes(
      deps,
      action.groups.flatMap((group) => group.targets),
    )
    return
  }
  if (action.type === 'navigate') {
    checkHandle(deps, action.target)
    return
  }
  if (action.type === 'navigateByValue') {
    checkValues(
      action.routes.map((route) => route.value),
      '按值跳转路由',
    )
    for (const route of action.routes) checkHandle(deps, route.target)
    return
  }
  if (action.targets.length === 0) {
    throw new Error('显隐类动作的 targets 不能为空，那条规则点了什么也不会发生')
  }
  checkNodes(deps, action.targets)
}

/**
 * 校验指定目标节点 ID 集合均存在于当前画布。
 * @param deps 元数据面工具依赖
 * @param targets 待校验的目标节点 ID 列表
 */
function checkNodes(deps: MetaSurfaceDeps, targets: readonly string[]): void {
  const known = new Set(deps.editor.nodes.value.map((one) => one.id))
  const missing = targets.filter((id) => !known.has(id))
  if (missing.length > 0) {
    throw new Error(`画布上没有这些节点：${missing.join('、')}`)
  }
}

/**
 * 校验按值分派规则的取值列表非空且无重复。
 * @param values 待校验的匹配值列表
 * @param what 用于错误提示的配置项名称
 */
function checkValues(values: readonly string[], what: string): void {
  if (values.length === 0) throw new Error(`${what}一条都没有，配了不会有效果`)
  if (values.some((value) => value === '')) {
    throw new Error(
      `${what}的值不能留空：不带值的事件一律不派发，留空即永不命中`,
    )
  }
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) repeated.add(value)
    seen.add(value)
  }
  if (repeated.size > 0) {
    throw new Error(
      `${what}的值重复了：${[...repeated].join('、')}；` +
        '同一个值只有第一条生效',
    )
  }
}

/**
 * 校验跨屏跳转目标是否为合法的非画布节点句柄。
 * @param deps 元数据面工具依赖
 * @param handle 目标大屏句柄
 */
function checkHandle(deps: MetaSurfaceDeps, handle: string): void {
  if (handle === '') {
    throw new Error('跳转目标不能留空，先用 dashboards.list 挑一张大屏')
  }
  if (deps.editor.nodes.value.some((one) => one.id === handle)) {
    throw new Error(
      `${handle} 是这一屏上的画布节点，不是大屏 id；` +
        '跳转目标要的是另一张大屏，用 dashboards.list 取',
    )
  }
}

/**
 * 创建按节点 ID 获取显示标签的查询函数。
 * @param deps 元数据面工具依赖
 */
function labelReader(deps: MetaSurfaceDeps): (nodeId: string) => string {
  return (nodeId) => {
    const node = deps.editor.nodes.value.find((one) => one.id === nodeId)
    return node === undefined ? nodeId : nodeLabelOf(node, deps.getManifest)
  }
}

/**
 * 按节点 ID 查找当前画布中的节点。
 * @param deps 元数据面工具依赖
 * @param nodeId 目标节点 ID
 */
function nodeOf(deps: MetaSurfaceDeps, nodeId: string): DashboardNodePayload {
  const node = deps.editor.nodes.value.find((one) => one.id === nodeId)
  if (node === undefined) throw new Error(`画布上没有 ${nodeId} 这个节点`)
  return node
}

/**
 * 读取必填的布尔参数。
 * @param call 工具调用请求
 * @param name 参数名称
 */
function boolArg(call: AssistantToolCall, name: string): boolean {
  const given = call.arguments[name]
  if (typeof given !== 'boolean') {
    throw new Error(`${call.name} 的 ${name} 必须是真假值`)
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

/**
 * 读取可选的非空字符串参数，缺失或空串时返回 null。
 * @param call 工具调用请求
 * @param name 参数名称
 */
function optionalText(call: AssistantToolCall, name: string): string | null {
  const given = call.arguments[name]
  return typeof given === 'string' && given !== '' ? given : null
}

/**
 * @fileoverview 提供联动编辑所需的事件与动作选项、规则摘要、事件源判定及动作类型切换默认值。
 */
import type {
  ConfigField,
  DashboardNodePayload,
  DtSelectOption,
  InteractionAction,
  InteractionEventName,
  InteractionRule,
  ModuleManifest,
} from '@dt/contracts'
import { INTERACTION_EVENTS } from '@dt/contracts'
import type { GetModuleManifest } from '@dt/runtime'

import { nodeLabelOf } from '@/features/dashboard/nodeLabel'

/** 联动动作类型判别键。 */
export type InteractionActionType = InteractionAction['type']

// 跳转目标大屏选择器字段声明
export const NAVIGATE_TARGET_FIELD: ConfigField = {
  key: 'target',
  label: '目标大屏',
  type: 'dashboard-ref',
  placeholder: '目标大屏 id',
}

// 交互事件中文名称映射
const EVENT_LABELS: Record<InteractionEventName, string> = {
  click: '点击',
  change: '变化',
  select: '选项点击',
  roamComplete: '漫游结束',
}

// 联动动作中文名称映射
const ACTION_LABELS: Record<InteractionActionType, string> = {
  show: '显示目标',
  hide: '隐藏目标',
  toggle: '切换目标显隐',
  setActive: '按值互斥切换',
  openModal: '弹出弹窗',
  closeModal: '关闭弹窗',
  navigate: '跳转到大屏',
  navigateByValue: '按值跳转大屏',
}

// 联动动作下拉展示顺序
const ACTION_TYPES = [
  'show',
  'hide',
  'toggle',
  'setActive',
  'openModal',
  'closeModal',
  'navigate',
  'navigateByValue',
] as const satisfies readonly InteractionActionType[]

const DEFAULT_INTERACTION_EVENTS: readonly InteractionEventName[] = ['click'] // 未声明时默认支持的事件

/**
 * 获取模块支持的交互事件列表。
 * @param manifest 源节点模块清单，缺省时返回默认事件
 */
export function supportedEventsOf(
  manifest: ModuleManifest | undefined,
): readonly InteractionEventName[] {
  return manifest?.interactionEvents ?? DEFAULT_INTERACTION_EVENTS
}

/**
 * 生成源节点触发事件的下拉选项，并保留当前引用的不支持事件并标注提示。
 * @param manifest 源节点模块清单
 * @param currentEvent 规则当前引用的事件名
 */
export function eventOptionsFor(
  manifest: ModuleManifest | undefined,
  currentEvent: InteractionEventName,
): DtSelectOption[] {
  const supported = supportedEventsOf(manifest)
  return INTERACTION_EVENTS.filter(
    (event) => supported.includes(event) || event === currentEvent,
  ).map((event) => ({
    value: event,
    label: supported.includes(event)
      ? EVENT_LABELS[event]
      : `${EVENT_LABELS[event]}（该模块不会发出此事件）`,
  }))
}

// 联动动作下拉选项
export const ACTION_OPTIONS: readonly DtSelectOption[] = ACTION_TYPES.map(
  (type) => ({ value: type, label: ACTION_LABELS[type] }),
)

/**
 * 判断字符串是否为合法的交互事件名。
 * @param raw 待校验字符串
 */
export function isEventName(raw: string): raw is InteractionEventName {
  return (INTERACTION_EVENTS as readonly string[]).includes(raw)
}

/**
 * 判断字符串是否为合法的联动动作类型。
 * @param raw 待校验字符串
 */
export function isActionType(raw: string): raw is InteractionActionType {
  return (ACTION_TYPES as readonly string[]).includes(raw)
}

/**
 * 判断节点是否可作为联动事件源。
 * @param node 节点模块信息
 * @param getManifest 模块清单读取函数
 */
export function isInteractiveSource(
  node: Pick<DashboardNodePayload, 'moduleType'>,
  getManifest: GetModuleManifest,
): boolean {
  const manifest = getManifest(node.moduleType)
  if (manifest === undefined) return false
  return manifest.hostClickable === true || manifest.emitsInteractions === true
}

/**
 * 生成节点下拉选项列表，同名节点附带坐标以作区分。
 * @param nodes 候选节点列表
 * @param getManifest 模块清单读取函数
 */
export function nodeOptionsOf(
  nodes: readonly DashboardNodePayload[],
  getManifest: GetModuleManifest,
): DtSelectOption[] {
  const labels = nodes.map((node) => nodeLabelOf(node, getManifest))
  return nodes.map((node, at) => {
    const label = labels[at] ?? ''
    const isShared = labels.filter((one) => one === label).length > 1
    return {
      value: node.id,
      label: isShared
        ? `${label} · (${String(node.x)}, ${String(node.y)})`
        : label,
    }
  })
}

/**
 * 生成联动动作的简短摘要文本。
 * @param action 联动动作配置
 * @param labelOf 节点显示名称查询函数
 */
function actionSummary(
  action: InteractionAction,
  labelOf: (nodeId: string) => string,
): string {
  if (action.type === 'closeModal') return ACTION_LABELS.closeModal
  if (action.type === 'navigate') {
    return action.target === ''
      ? `${ACTION_LABELS.navigate}（未挑目标）`
      : ACTION_LABELS.navigate
  }
  if (action.type === 'navigateByValue') {
    return `${ACTION_LABELS.navigateByValue}（${action.routes.length} 条）`
  }
  if (action.type === 'openModal') {
    return `${ACTION_LABELS.openModal}：${labelOf(action.target)}`
  }
  if (action.type === 'setActive') {
    return `${ACTION_LABELS.setActive}（${action.groups.length} 组）`
  }
  return `${ACTION_LABELS[action.type]}（${action.targets.length} 个）`
}

/**
 * 生成单条联动规则的摘要文案。
 * @param rule 联动规则
 * @param labelOf 节点显示名称查询函数
 */
export function ruleSummary(
  rule: InteractionRule,
  labelOf: (nodeId: string) => string,
): string {
  const source = `${labelOf(rule.source.nodeId)} · ${EVENT_LABELS[rule.source.event]}`
  return `${source} → ${actionSummary(rule.action, labelOf)}`
}

/**
 * 提取联动动作所作用的节点标识列表。
 * @param action 联动动作配置
 */
function actionTargets(action: InteractionAction): readonly string[] {
  if (action.type === 'closeModal') return []
  if (action.type === 'navigate' || action.type === 'navigateByValue') return []
  if (action.type === 'openModal') return [action.target]
  if (action.type === 'setActive') {
    return action.groups.flatMap((group) => group.targets)
  }
  return action.targets
}

/**
 * 判断联动规则是否涉及指定节点（作为源节点或目标节点）。
 * @param rule 联动规则
 * @param nodeId 目标节点标识
 */
export function ruleTouchesNode(
  rule: InteractionRule,
  nodeId: string,
): boolean {
  return (
    rule.source.nodeId === nodeId || actionTargets(rule.action).includes(nodeId)
  )
}

/**
 * 基于当前动作构造单目标大屏跳转动作，兼容已有跳转目标。
 * @param current 当前联动动作
 */
function navigateFrom(current: InteractionAction): InteractionAction {
  if (current.type === 'navigate') return current
  if (current.type === 'navigateByValue') {
    return { type: 'navigate', target: current.routes[0]?.target ?? '' }
  }
  return { type: 'navigate', target: '' }
}

/**
 * 基于当前动作构造按值跳转动作，保留已有单目标大屏配置。
 * @param current 当前联动动作
 */
function navigateByValueFrom(current: InteractionAction): InteractionAction {
  if (current.type === 'navigateByValue') return current
  if (current.type === 'navigate' && current.target !== '') {
    return {
      type: 'navigateByValue',
      routes: [{ value: '', target: current.target }],
    }
  }
  return { type: 'navigateByValue', routes: [] }
}

/**
 * 构造显隐类联动动作并尽量复用已有目标节点列表。
 * @param type 目标显隐动作类型
 * @param current 当前联动动作
 */
function visibilityFrom(
  type: 'show' | 'hide' | 'toggle',
  current: InteractionAction,
): InteractionAction {
  return { type, targets: 'targets' in current ? current.targets : [] }
}

/**
 * 切换动作类型时生成新的联动动作并尽可能保留同族配置。
 * @param type 新动作类型
 * @param current 当前联动动作
 * @param fallbackTarget 切换为弹窗动作时的默认目标节点标识
 */
export function actionForType(
  type: InteractionActionType,
  current: InteractionAction,
  fallbackTarget: string,
): InteractionAction {
  if (type === 'show' || type === 'hide' || type === 'toggle') {
    return visibilityFrom(type, current)
  }
  if (type === 'setActive') {
    return { type, groups: current.type === 'setActive' ? current.groups : [] }
  }
  if (type === 'openModal') {
    return {
      type,
      target: current.type === 'openModal' ? current.target : fallbackTarget,
    }
  }
  if (type === 'navigate') return navigateFrom(current)
  if (type === 'navigateByValue') return navigateByValueFrom(current)
  return { type: 'closeModal' }
}

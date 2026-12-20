/**
 * @fileoverview 节点交互联动运行时，管理显隐切换、互斥激活、节点弹窗状态及跨屏导航事件的规则匹配与分发。
 */
import { reactive, shallowRef, type InjectionKey, type ShallowRef } from 'vue'
import type {
  DashboardHandle,
  InteractionAction,
  InteractionEvent,
  InteractionEventName,
  InteractionNavigateByValueAction,
  InteractionRule,
  InteractionSetActiveAction,
  InteractionShowAction,
} from '@dt/contracts'

/** 宿主向联动运行时提供的外部能力端口。 */
export interface InteractionPorts {
  /** 跳转到指定大屏句柄。 */
  navigate?: (handle: DashboardHandle) => void
  /** 获取当前大屏句柄。 */
  currentHandle?: () => DashboardHandle
}

/** 参与联动的节点及其初始可见性。 */
export interface InteractionNode {
  nodeId: string
  isVisible: boolean
}

/** 初始选中的节点值配置。 */
export interface InitialSelection {
  nodeId: string
  value: string
}

/** 当前打开的节点弹窗信息。 */
export interface ActiveModal {
  /** 弹窗展示的目标根节点标识。 */
  nodeId: string
  /** 弹窗标题，为空时不显示标题栏。 */
  title: string
}

/** 初始选中列表或其延迟计算函数。 */
type InitialSelections =
  readonly InitialSelection[] | (() => readonly InitialSelection[])

/** 节点交互联动运行时实例接口。 */
export interface InteractionRuntime {
  /** 切换文档期间是否保持当前选中值。 */
  readonly holdActiveValue?: boolean
  /**
   * 重新装载规则、节点与初始选中状态并重置临时显隐与弹窗。
   * @param rules 联动规则列表
   * @param nodes 参与联动的节点列表
   * @param initialSelections 初始选中状态或其提供函数
   */
  init(
    rules: readonly InteractionRule[],
    nodes: readonly InteractionNode[],
    initialSelections?: InitialSelections,
  ): void
  /**
   * 分发指定源节点触发的联动事件。
   * @param sourceNodeId 触发事件的节点标识
   * @param event 联动事件对象
   */
  dispatch(sourceNodeId: string, event: InteractionEvent): void
  /**
   * 查询指定节点当前的可见性。
   * @param nodeId 目标节点标识
   */
  isVisible(nodeId: string): boolean
  /** 当前打开的弹窗状态。 */
  readonly activeModal: ShallowRef<ActiveModal | null>
  /** 关闭当前打开的弹窗。 */
  closeModal(): void
  /**
   * 判断指定源节点是否配置了联动规则。
   * @param sourceNodeId 源节点标识
   * @param event 可选的事件名过滤条件
   */
  hasRules(sourceNodeId: string, event?: InteractionEventName): boolean
  /**
   * 获取源节点在按值跳转规则中对应当前大屏的选中值。
   * @param sourceNodeId 源节点标识
   */
  activeValueOf(sourceNodeId: string): string
}

// 联动运行时依赖注入键
export const INTERACTION_KEY: InjectionKey<InteractionRuntime> =
  Symbol('dt-interaction')

/**
 * 过滤互斥切换规则中已不存在于源控件选项内的失效分组。
 * @param rules 待清理的联动规则列表
 * @param itemsOf 查询指定源节点当前选项键的函数
 */
export function reconcileSetActiveGroups(
  rules: readonly InteractionRule[],
  itemsOf: (sourceNodeId: string) => readonly string[] | null,
): InteractionRule[] {
  return rules.map((rule) => {
    if (rule.action.type !== 'setActive') return rule
    const keys = itemsOf(rule.source.nodeId)
    if (keys === null) return rule
    const valid = new Set(keys)
    return {
      ...rule,
      action: {
        type: 'setActive',
        groups: rule.action.groups.filter((group) => valid.has(group.value)),
      },
    }
  })
}

/** 联动运行时内部状态容器。 */
interface RuntimeState {
  /** 临时显隐覆盖映射。 */
  overrides: Record<string, boolean>
  /** 当前生效的联动规则列表。 */
  rules: ShallowRef<readonly InteractionRule[]>
  activeModal: ShallowRef<ActiveModal | null>
  /** 当前参与联动的节点列表。 */
  nodes: ShallowRef<readonly InteractionNode[]>
  ports: InteractionPorts
}

/**
 * 查询节点的持久初始可见性，未知节点默认可见。
 * @param state 联动运行时状态
 * @param nodeId 目标节点标识
 */
function persistedVisible(state: RuntimeState, nodeId: string): boolean {
  return (
    state.nodes.value.find((node) => node.nodeId === nodeId)?.isVisible ?? true
  )
}

/**
 * 查询节点当前的有效可见性。
 * @param state 联动运行时状态
 * @param nodeId 目标节点标识
 */
function currentVisible(state: RuntimeState, nodeId: string): boolean {
  return state.overrides[nodeId] ?? persistedVisible(state, nodeId)
}

/**
 * 判断节点是否存在于当前联动节点列表中。
 * @param state 联动运行时状态
 * @param nodeId 目标节点标识
 */
function knows(state: RuntimeState, nodeId: string): boolean {
  return state.nodes.value.some((node) => node.nodeId === nodeId)
}

/**
 * 将事件值规范化为用于匹配分组或路由的字符串键。
 * @param value 事件携带的原始值
 */
function selectedKey(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return ''
}

/**
 * 执行互斥激活切换动作，仅显示命中分组的目标节点。
 * @param state 联动运行时状态
 * @param action 互斥切换动作配置
 * @param event 触发动作的联动事件
 */
function applySetActive(
  state: RuntimeState,
  action: InteractionSetActiveAction,
  event: InteractionEvent,
): void {
  const selected = selectedKey(event.value)
  const visibility = new Map<string, boolean>()
  for (const group of action.groups) {
    for (const target of group.targets) {
      visibility.set(
        target,
        group.value === selected || visibility.get(target) === true,
      )
    }
  }
  for (const [target, isVisible] of visibility) {
    if (knows(state, target)) state.overrides[target] = isVisible
  }
}

/**
 * 执行目标节点的显示、隐藏或切换可见性动作。
 * @param state 联动运行时状态
 * @param action 显隐切换动作配置
 */
function applyVisibility(
  state: RuntimeState,
  action: InteractionShowAction,
): void {
  for (const target of action.targets) {
    if (!knows(state, target)) continue
    if (action.type === 'show') state.overrides[target] = true
    else if (action.type === 'hide') state.overrides[target] = false
    else state.overrides[target] = !currentVisible(state, target)
  }
}

/**
 * 通过宿主导航端口跳转到非空目标大屏句柄。
 * @param state 联动运行时状态
 * @param target 目标大屏句柄
 */
function applyNavigate(state: RuntimeState, target: DashboardHandle): void {
  if (target === '') return
  state.ports.navigate?.(target)
}

/**
 * 根据事件值匹配跳转路由并触发导航。
 * @param state 联动运行时状态
 * @param action 按值跳转动作配置
 * @param event 触发动作的联动事件
 */
function applyNavigateByValue(
  state: RuntimeState,
  action: InteractionNavigateByValueAction,
  event: InteractionEvent,
): void {
  const selected = selectedKey(event.value)
  if (selected === '') return
  const hit = action.routes.find((route) => route.value === selected)
  if (hit !== undefined) applyNavigate(state, hit.target)
}

/**
 * 按动作类型分发并执行单条联动动作。
 * @param state 联动运行时状态
 * @param action 联动动作配置
 * @param event 触发动作的联动事件
 */
function applyAction(
  state: RuntimeState,
  action: InteractionAction,
  event: InteractionEvent,
): void {
  if (action.type === 'openModal') {
    if (knows(state, action.target)) {
      state.activeModal.value = {
        nodeId: action.target,
        title: action.title ?? '',
      }
    }
    return
  }
  if (action.type === 'closeModal') {
    state.activeModal.value = null
    return
  }
  if (action.type === 'setActive') {
    applySetActive(state, action, event)
    return
  }
  if (action.type === 'navigate') {
    applyNavigate(state, action.target)
    return
  }
  if (action.type === 'navigateByValue') {
    applyNavigateByValue(state, action, event)
    return
  }
  applyVisibility(state, action)
}

/**
 * 重放初始选中值对应的互斥切换规则。
 * @param state 联动运行时状态
 * @param initialSelections 初始选中列表
 */
function applyInitialSelections(
  state: RuntimeState,
  initialSelections: readonly InitialSelection[],
): void {
  for (const selection of initialSelections) {
    for (const rule of state.rules.value) {
      if (rule.source.event !== 'select') continue
      if (rule.action.type !== 'setActive') continue
      if (rule.source.nodeId !== selection.nodeId) continue
      applyAction(state, rule.action, {
        event: 'select',
        value: selection.value,
      })
    }
  }
}

/**
 * 初始化联动运行时的规则、节点与初始选中状态。
 * @param state 联动运行时状态
 * @param nextRules 新的联动规则列表
 * @param nextNodes 新的节点列表
 * @param initialSelections 初始选中状态或其提供函数
 */
function initIn(
  state: RuntimeState,
  nextRules: readonly InteractionRule[],
  nextNodes: readonly InteractionNode[],
  initialSelections: InitialSelections,
): void {
  state.rules.value = nextRules
  state.nodes.value = nextNodes
  for (const key of Object.keys(state.overrides)) delete state.overrides[key]
  state.activeModal.value = null
  applyInitialSelections(
    state,
    typeof initialSelections === 'function'
      ? initialSelections()
      : initialSelections,
  )
}

/**
 * 匹配并执行指定源节点事件命中的所有联动规则。
 * @param state 联动运行时状态
 * @param sourceNodeId 触发事件的源节点标识
 * @param event 联动事件对象
 */
function dispatchIn(
  state: RuntimeState,
  sourceNodeId: string,
  event: InteractionEvent,
): void {
  for (const rule of state.rules.value) {
    if (rule.source.event !== event.event) continue
    if (rule.source.nodeId !== sourceNodeId) continue
    applyAction(state, rule.action, event)
  }
}

/**
 * 查找源节点按值跳转规则中指向当前大屏句柄的路由值。
 * @param state 联动运行时状态
 * @param sourceNodeId 源节点标识
 */
function activeValueIn(state: RuntimeState, sourceNodeId: string): string {
  const handle = state.ports.currentHandle?.() ?? ''
  if (handle === '') return ''
  for (const rule of state.rules.value) {
    if (rule.source.nodeId !== sourceNodeId) continue
    if (rule.action.type !== 'navigateByValue') continue
    const hit = rule.action.routes.find(
      (route) => route.value !== '' && route.target === handle,
    )
    if (hit !== undefined) return hit.value
  }
  return ''
}

/**
 * 判断源节点是否存在匹配的联动规则。
 * @param state 联动运行时状态
 * @param sourceNodeId 源节点标识
 * @param event 可选的事件名过滤条件
 */
function hasRulesIn(
  state: RuntimeState,
  sourceNodeId: string,
  event?: InteractionEventName,
): boolean {
  return state.rules.value.some(
    (rule) =>
      (event === undefined || rule.source.event === event) &&
      rule.source.nodeId === sourceNodeId,
  )
}

/**
 * 创建一个仅存内存态的节点交互联动运行时实例。
 * @param ports 宿主提供的外部导航与句柄端口
 */
export function createInteractionRuntime(
  ports: InteractionPorts = {},
): InteractionRuntime {
  const state: RuntimeState = {
    overrides: reactive<Record<string, boolean>>({}),
    rules: shallowRef<readonly InteractionRule[]>([]),
    activeModal: shallowRef<ActiveModal | null>(null),
    nodes: shallowRef<readonly InteractionNode[]>([]),
    ports,
  }

  return {
    init: (rules, nodes, initialSelections = []) => {
      initIn(state, rules, nodes, initialSelections)
    },
    dispatch: (sourceNodeId, event) => {
      dispatchIn(state, sourceNodeId, event)
    },
    isVisible: (nodeId) => currentVisible(state, nodeId),
    activeModal: state.activeModal,
    closeModal: () => {
      state.activeModal.value = null
    },
    hasRules: (sourceNodeId, event) => hasRulesIn(state, sourceNodeId, event),
    activeValueOf: (sourceNodeId) => activeValueIn(state, sourceNodeId),
  }
}

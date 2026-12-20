/**
 * @fileoverview 画布节点联动契约，定义控件事件与显隐切换、互斥组、弹窗及跨屏跳转动作。
 */

// 控件支持上抛的交互事件名
export const INTERACTION_EVENTS = [
  'click',
  'change',
  'select',
  'roamComplete',
] as const
/** 控件交互事件名。 */
export type InteractionEventName = (typeof INTERACTION_EVENTS)[number]

/** 控件上抛的一次交互事件。 */
export interface InteractionEvent {
  event: InteractionEventName
  /** 事件携带值。 */
  value?: unknown
}

/** 控制一组目标节点运行时显隐的动作。 */
export interface InteractionShowAction {
  type: 'show' | 'hide' | 'toggle'
  /** 目标节点 id 列表。 */
  targets: string[]
}

/** 按匹配值进行互斥显隐切换的动作。 */
export interface InteractionSetActiveAction {
  type: 'setActive'
  groups: { value: string; targets: string[] }[]
}

/** 打开目标节点弹窗的动作。 */
export interface InteractionOpenModalAction {
  type: 'openModal'
  /** 弹窗内容根节点 id。 */
  target: string
  /** 可选弹窗标题；留空时不渲染标题栏。 */
  title?: string
}

/** 关闭当前弹窗的动作。 */
export interface InteractionCloseModalAction {
  type: 'closeModal'
}

/** 跨屏跳转目标大屏句柄。 */
export type DashboardHandle = string

/** 跳转到目标大屏的动作。 */
export interface InteractionNavigateAction {
  type: 'navigate'
  target: DashboardHandle
}

/** 按事件值分流跳转目标大屏的动作。 */
export interface InteractionNavigateByValueAction {
  type: 'navigateByValue'
  routes: { value: string; target: DashboardHandle }[]
}

/** 支持的联动动作联合类型。 */
export type InteractionAction =
  | InteractionShowAction
  | InteractionSetActiveAction
  | InteractionOpenModalAction
  | InteractionCloseModalAction
  | InteractionNavigateAction
  | InteractionNavigateByValueAction

/** 单条节点联动规则。 */
export interface InteractionRule {
  id: string
  source: {
    /** 事件源节点 id。 */
    nodeId: string
    event: InteractionEventName
  }
  action: InteractionAction
}

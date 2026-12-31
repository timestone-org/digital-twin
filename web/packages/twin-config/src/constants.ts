/** @fileoverview 孪生视图绑定槽键、数组行字段键构造与文档格式版本常量。 */
import type { BindingSpec } from '@dt/contracts'

export const TWIN_ANIMATION_BINDING_KEY = 'animationValues' // 模型动画触发值绑定槽键
export const TWIN_MODEL_EFFECT_BINDING_KEY = 'modelEffectValues' // 模型特效变量绑定槽键

export const TWIN_CONFIG_KEY = 'twin' // 节点配置中的孪生配置键名

export const TWIN_CONFIG_VERSION = 1 // 孪生配置文档格式版本

export const TWIN_PART_BINDING_KEY = 'partValues' // 部件状态染色绑定槽键
export const TWIN_PART_EFFECT_BINDING_KEY = 'partEffectValues' // 部件状态效果绑定槽键
export const TWIN_ANCHOR_BINDING_KEY = 'anchorValues' // 锚点读数绑定槽键
export const TWIN_PANEL_BINDING_KEY = 'panelValues' // 信息牌字段绑定槽键
export const TWIN_ARROW_BINDING_KEY = 'arrowValues' // 箭头读数绑定槽键
export const TWIN_FLOW_BINDING_KEY = 'flowValues' // 能量流绑定槽键
export const TWIN_PART_FIELD_BINDING_KEY = 'partFieldValues' // 部件详情字段绑定槽键

export const TWIN_VALUE_ROW_SLOTS = ['value'] as const // 单值类数组行子槽集合
/** 单值类数组行子槽类型。 */
export type TwinValueRowSlot = (typeof TWIN_VALUE_ROW_SLOTS)[number]

export const TWIN_FLOW_ROW_SLOTS = ['intensity', 'active'] as const // 能量流数组行子槽集合
/** 能量流数组行子槽类型。 */
export type TwinFlowRowSlot = (typeof TWIN_FLOW_ROW_SLOTS)[number]

/** 任意数组绑定行子槽类型。 */
export type TwinRowSlot = TwinValueRowSlot | TwinFlowRowSlot

export const TWIN_ANCHOR_ROW_SLOTS = TWIN_VALUE_ROW_SLOTS // 锚点数组行子槽集合
/** 锚点数组行子槽类型。 */
export type TwinAnchorRowSlot = TwinValueRowSlot

/**
 * 构造数组绑定行指定子槽的字段键。
 * @param slotKey 数组绑定槽键
 * @param index 归一化后的文档序下标
 * @param sub 行内子槽名
 */
export function arrayRowFieldKey(
  slotKey: string,
  index: number,
  sub: TwinRowSlot,
): string {
  return `${slotKey}[${index}].${sub}`
}

/**
 * 构造部件状态染色绑定行的字段键。
 * @param index 染色部件序号
 */
export function partRowFieldKey(index: number): string {
  return arrayRowFieldKey(TWIN_PART_BINDING_KEY, index, 'value')
}

/**
 * 构造部件状态效果绑定行的字段键。
 * @param index 效果部件序号
 */
export function partEffectRowFieldKey(index: number): string {
  return arrayRowFieldKey(TWIN_PART_EFFECT_BINDING_KEY, index, 'value')
}

/**
 * 构造锚点读数绑定行的字段键。
 * @param index 锚点序号
 */
export function anchorRowFieldKey(index: number): string {
  return arrayRowFieldKey(TWIN_ANCHOR_BINDING_KEY, index, 'value')
}

/**
 * 构造信息牌字段绑定行的字段键。
 * @param index 扁平化后的字段序号
 */
export function panelRowFieldKey(index: number): string {
  return arrayRowFieldKey(TWIN_PANEL_BINDING_KEY, index, 'value')
}

/**
 * 构造箭头读数绑定行的字段键。
 * @param index 箭头序号
 */
export function arrowRowFieldKey(index: number): string {
  return arrayRowFieldKey(TWIN_ARROW_BINDING_KEY, index, 'value')
}

/**
 * 构造能量流绑定行的字段键。
 * @param index 能量流序号
 * @param sub 行内子槽名
 */
export function flowRowFieldKey(index: number, sub: TwinFlowRowSlot): string {
  return arrayRowFieldKey(TWIN_FLOW_BINDING_KEY, index, sub)
}

/**
 * 构造部件详情字段绑定行的字段键。
 * @param index 扁平化后的详情字段序号
 */
export function partFieldRowFieldKey(index: number): string {
  return arrayRowFieldKey(TWIN_PART_FIELD_BINDING_KEY, index, 'value')
}

/**
 * 构造动画控制绑定行的字段键。
 * @param index 动画控制序号
 */
export function animationRowFieldKey(index: number): string {
  return arrayRowFieldKey(TWIN_ANIMATION_BINDING_KEY, index, 'value')
}

/**
 * 构造模型特效变量绑定行的字段键。
 * @param index 特效变量序号
 */
export function modelEffectRowFieldKey(index: number): string {
  return arrayRowFieldKey(TWIN_MODEL_EFFECT_BINDING_KEY, index, 'value')
}

// 孪生视图模块声明的绑定槽清单
export const TWIN_VIEW_BINDINGS: readonly BindingSpec[] = [
  {
    key: TWIN_ANIMATION_BINDING_KEY,
    label: '模型动画启停',
    dataType: 'number',
    isArray: true,
    isEntityPinned: true,
    arrayFields: [{ key: 'value', label: '运行状态', dataType: 'number' }],
  },
  {
    key: TWIN_MODEL_EFFECT_BINDING_KEY,
    label: '模型特效变量',
    dataType: 'number',
    isArray: true,
    isEntityPinned: true,
    arrayFields: [{ key: 'value', label: '变量值', dataType: 'number' }],
  },
  {
    key: TWIN_PART_BINDING_KEY,
    label: '部件状态染色',
    dataType: 'number',
    isArray: true,
    isEntityPinned: true,
    arrayFields: [{ key: 'value', label: '数值 / 状态', dataType: 'number' }],
  },
  {
    key: TWIN_PART_EFFECT_BINDING_KEY,
    label: '部件状态效果',
    dataType: 'number',
    isArray: true,
    isEntityPinned: true,
    arrayFields: [{ key: 'value', label: '开关 / 状态', dataType: 'number' }],
  },
  {
    key: TWIN_ANCHOR_BINDING_KEY,
    label: '锚点读数',
    dataType: 'number',
    isArray: true,
    isEntityPinned: true,
    arrayFields: [{ key: 'value', label: '数值', dataType: 'number' }],
  },
  {
    key: TWIN_PANEL_BINDING_KEY,
    label: '信息牌字段',
    dataType: 'number',
    isArray: true,
    isEntityPinned: true,
    arrayFields: [{ key: 'value', label: '数值', dataType: 'number' }],
  },
  {
    key: TWIN_ARROW_BINDING_KEY,
    label: '箭头读数',
    dataType: 'number',
    isArray: true,
    isEntityPinned: true,
    arrayFields: [{ key: 'value', label: '数值', dataType: 'number' }],
  },
  {
    key: TWIN_FLOW_BINDING_KEY,
    label: '能量流',
    dataType: 'number',
    isArray: true,
    isEntityPinned: true,
    arrayFields: [
      { key: 'intensity', label: '强度', dataType: 'number' },
      { key: 'active', label: '激活', dataType: 'boolean' },
    ],
  },
  {
    key: TWIN_PART_FIELD_BINDING_KEY,
    label: '部件详情字段',
    dataType: 'number',
    isArray: true,
    isEntityPinned: true,
    arrayFields: [{ key: 'value', label: '数值', dataType: 'number' }],
  },
]

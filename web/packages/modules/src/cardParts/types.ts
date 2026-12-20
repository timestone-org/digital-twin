/**
 * @fileoverview 卡片部件类型契约，定义子槽键、单元格视图、元信息与部件定义结构。
 */
import type { ConfigField, ModuleSlotMeta } from '@dt/contracts'
import type { Component } from 'vue'

// 卡片单元格支持的静态子槽键列表
export const CARD_SLOT_KEYS = [
  'value',
  'aux',
  'aux2',
  'ratio',
  'state',
  'extra1',
  'extra2',
  'extra3',
] as const
/** 卡片单元格子槽键联合类型。 */
export type CardSlotKey = (typeof CARD_SLOT_KEYS)[number]

/** 单元格级数值格式化口径。 */
export interface CardCellFormat {
  unit: string
  precision: number
  /** 缺失读数时的占位文本。 */
  emptyText: string
  thousands: boolean
  /** 是否按小数位数补零对齐。 */
  fixedDecimals: boolean
}

/** 传给部件的单元格视图数据与格式配置。 */
export interface CardCellView {
  /** 单元格名称。 */
  label: string
  /** 单元格基准色。 */
  color: string
  /** 单元格图标地址。 */
  icon: string
  /** 单元格各子槽当前取值。 */
  values: Readonly<Partial<Record<CardSlotKey, unknown>>>
  /** 全卡各子槽数值合计。 */
  totals: Readonly<Partial<Record<CardSlotKey, number>>>
  format: CardCellFormat
}

/** 传给部件的逐子槽取数元信息。 */
export interface CardPartMeta {
  /** 各子槽的取数状态映射。 */
  slots: Readonly<Partial<Record<CardSlotKey, ModuleSlotMeta>>>
  /** 是否包含逐槽取数状态。 */
  hasSlots: boolean
}

/** 部件渲染组件接收的标准属性。 */
export interface CardPartProps {
  /** 当前部件的去前缀配置对象。 */
  part: Record<string, unknown>
  cell: CardCellView
  meta: CardPartMeta
}

/** 原始卡片部件定义输入。 */
export interface CardPartInput {
  /** 部件档名。 */
  kind: string
  label: string
  /** 部件图标名称。 */
  icon: string
  /** 部件用途简介。 */
  hint: string
  /** 部件未前缀化的配置字段列表。 */
  fields: ConfigField[]
  /** 部件读取的子槽键列表。 */
  slots: readonly CardSlotKey[]
  /** 部件异步组件加载器。 */
  component: () => Promise<{ default: Component }>
}

/** 经规范化前缀处理后的卡片部件定义。 */
export interface CardPartDefinition extends CardPartInput {
  /** 已前缀化并关联档名条件的配置字段列表。 */
  fields: ConfigField[]
}

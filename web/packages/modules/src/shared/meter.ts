/** @fileoverview 进度组件视图模型、分段计算与 CSS 变量定义。 */
import type { CSSProperties } from 'vue'

/** 进度组件展示形态。 */
export type MeterKind = 'bar' | 'track' | 'segments'

/** 进度组件渲染视图模型。 */
export interface MeterView {
  /** 是否显示该进度条。 */
  show: boolean
  /** 前置标签文本。 */
  label: string
  /** 百分比读数文本。 */
  text: string
  /** 填充宽度百分比文本，空串时不渲染填充。 */
  fill: string
  /** 分段形态下的点亮计数，非分段形态为 null。 */
  segments: MeterSegments | null
}

/** 分段进度条的点亮计数。 */
export interface MeterSegments {
  /** 总格数。 */
  total: number
  /** 点亮格数。 */
  lit: number
}

/**
 * 按百分比四舍五入计算分段进度条的点亮格数，非正总格数返回零。
 * @param percent 百分比数值
 * @param total 总格数
 */
export function litSegments(percent: number, total: number): MeterSegments {
  if (total <= 0) return { total: 0, lit: 0 }
  const clamped = Math.max(0, Math.min(100, percent))
  return { total, lit: Math.round((clamped / 100) * total) }
}

/** 粗轨道进度条量程与显示配置。 */
export interface MeterScale {
  min: number
  max: number
  /** 目标标记原值，为空时不显示。 */
  target: number | null
  targetLabel: string
  /** 是否使用万单位格式。 */
  wanFormat: boolean
  /** 万单位格式的小数位数。 */
  wanDigits: number
  /** 轨道内读数的小数位数。 */
  precision: number
  /** 轨道内读数原值，为空时不显示。 */
  pillValue: number | null
  pillUnit: string
}

/** 进度组件支持的 CSS 变量名联合。 */
export type MeterVarName =
  | '--dt-meter-h'
  | '--dt-meter-w'
  | '--dt-meter-color'
  | '--dt-meter-base'
  | '--dt-meter-glow'
  | '--dt-meter-gap'

// 进度组件 CSS 变量名列表
export const METER_VAR_NAMES: readonly MeterVarName[] = [
  '--dt-meter-h',
  '--dt-meter-w',
  '--dt-meter-color',
  '--dt-meter-base',
  '--dt-meter-glow',
  '--dt-meter-gap',
]

/** 进度组件样式变量映射类型。 */
export type MeterVars = CSSProperties & Partial<Record<MeterVarName, string>>

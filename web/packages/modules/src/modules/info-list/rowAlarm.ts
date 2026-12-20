/**
 * @fileoverview 信息列表行内徽章、告警态与进度条百分比的构建逻辑。
 */
import type { CSSProperties } from 'vue'

import { fmtTrim, NO_DATA } from '../../shared/format'
import type { MeterView } from '../../shared/meter'
import { toDeviceStatus, type DeviceStatus } from '../../shared/status'
import { isAlarmLevel, levelColor } from '../../shared/thresholds'

import type { BadgeLook, MeterLook } from './look'
import { LEVEL_TEXT, type ListMeterSource2 } from './options'
import type { ValueHit } from './rules'

/** 信息列表徽章样式变量名。 */
type IlBadgeVarName = '--il-badge-color'

/** 徽章元素注入的样式变量映射。 */
export type ListBadgeVars = CSSProperties &
  Partial<Record<IlBadgeVarName, string>>

// 信息列表徽章样式变量名清单
export const IL_BADGE_VAR_NAMES: readonly IlBadgeVarName[] = [
  '--il-badge-color',
]

/** 单个徽章的渲染视图数据。 */
export interface BadgeView {
  /** 徽章来源类型；none 表示不显示。 */
  kind: BadgeLook['kind']
  /** 设备状态值；非设备状态模式为 null。 */
  status: DeviceStatus | null
  /** 徽章文字；设备状态模式为空串。 */
  text: string
  /** 徽章颜色；设备状态模式为空串。 */
  color: string
  /** 徽章元素样式变量。 */
  vars: ListBadgeVars
}

/** 进度条渲染视图数据。 */
export type { MeterView } from '../../shared/meter'

/** 计算进度条百分比所需的输入数值。 */
export interface MeterInput {
  value: number | null
  aux: number | null
  aux2: number | null
  aux3: number | null
  /** 量程下限。 */
  min: number | null
  /** 量程上限。 */
  max: number | null
  /** 全表正数合计，用作全表占比分母。 */
  shareBasis: number
  /** 全表是否存在有效主读数。 */
  anyValue: boolean
}

/** 构建单条进度条的输入参数。 */
export interface MeterBuild {
  meter: MeterLook
  /** 进度条数据源；none 表示不显示。 */
  source: ListMeterSource2
  label: string
  input: MeterInput
}

/** 构建单个徽章的输入参数。 */
export interface BadgeBuild {
  look: BadgeLook
  /** 设备状态槽原值。 */
  status: unknown
  /** 目标读数命中的取值规则。 */
  hit: ValueHit | null
}

const FULL_PERCENT = 100 // 百分比满量程基数

// 空徽章默认视图对象
const EMPTY_BADGE: BadgeView = {
  kind: 'none',
  status: null,
  text: '',
  color: '',
  vars: {},
}

// 空进度条默认视图对象
const EMPTY_METER: MeterView = {
  show: false,
  label: '',
  text: '',
  fill: '',
  segments: null,
}

/**
 * 按数据源名称获取对应副读数数值，未匹配时返回 null。
 * @param source 数据源名称
 * @param input 行数值输入
 */
function auxOf(source: string, input: MeterInput): number | null {
  if (source === 'aux') return input.aux
  if (source === 'aux2') return input.aux2
  return source === 'aux3' ? input.aux3 : null
}

/**
 * 计算主读数在行内量程中的百分比，无有效量程时返回 null。
 * @param input 行数值输入
 */
function rangePercent(input: MeterInput): number | null {
  const { value, min, max } = input
  if (value === null || min === null || max === null || max <= min) return null
  return ((value - min) / (max - min)) * FULL_PERCENT
}

/**
 * 计算主读数占全表正数合计的百分比，非正值计为 0%。
 * @param input 行数值输入
 */
function sharePercent(input: MeterInput): number | null {
  const { value, shareBasis, anyValue } = input
  if (value === null || !anyValue) return null
  if (value <= 0) return 0
  return shareBasis > 0 ? (value / shareBasis) * FULL_PERCENT : 0
}

/**
 * 按指定数据源计算进度条百分比，无法计算时返回 null。
 * @param source 进度条数据源
 * @param input 行数值输入
 */
export function meterPercent(
  source: ListMeterSource2,
  input: MeterInput,
): number | null {
  if (source === 'range') return rangePercent(input)
  if (source === 'share') return sharePercent(input)
  return auxOf(source, input)
}

/**
 * 格式化百分比显示文本，空值返回占位符。
 * @param pct 百分比数值
 */
function percentText(pct: number | null): string {
  return pct === null ? NO_DATA : `${fmtTrim(pct, 2)}%`
}

/**
 * 计算进度条填充宽度百分比字符串，非正值或空值返回空串。
 * @param pct 百分比数值
 */
function fillWidth(pct: number | null): string {
  if (pct === null || pct <= 0) return ''
  return `${Math.min(FULL_PERCENT, pct).toFixed(1)}%`
}

/**
 * 根据配置与行取值构建进度条渲染视图。
 * @param build 进度条构建参数
 */
export function buildMeter(build: MeterBuild): MeterView {
  if (build.meter.kind === 'none' || build.source === 'none') return EMPTY_METER
  const pct = meterPercent(build.source, build.input)
  return {
    show: true,
    label: build.label,
    text: build.meter.showPercent ? percentText(pct) : '',
    fill: fillWidth(pct),
    segments: null,
  }
}

/**
 * 构建带文案和颜色变量的自定义徽章视图。
 * @param kind 徽章来源类型
 * @param text 显示文案
 * @param color 徽章颜色
 */
function painted(
  kind: BadgeLook['kind'],
  text: string,
  color: string,
): BadgeView {
  return {
    kind,
    status: null,
    text,
    color,
    vars: { '--il-badge-color': color },
  }
}

/**
 * 根据徽章配置、设备状态与命中规则构建徽章渲染视图。
 * @param build 徽章构建参数
 */
export function buildBadge(build: BadgeBuild): BadgeView {
  const { kind } = build.look
  if (kind === 'device') {
    return { ...EMPTY_BADGE, kind, status: toDeviceStatus(build.status) }
  }
  const hit = build.hit
  if (kind === 'none' || hit === null) return EMPTY_BADGE
  if (kind === 'severity') {
    return painted(kind, LEVEL_TEXT[hit.level], levelColor(hit.level))
  }
  if (hit.label === '') return EMPTY_BADGE
  return painted(kind, hit.label, hit.color)
}

/**
 * 判断当前行是否处于告警状态。
 * @param build 徽章与规则判定输入
 */
export function isRowAlarming(build: BadgeBuild): boolean {
  if (build.look.kind === 'device') {
    return toDeviceStatus(build.status) === 'alarm'
  }
  return build.hit !== null && isAlarmLevel(build.hit.level)
}

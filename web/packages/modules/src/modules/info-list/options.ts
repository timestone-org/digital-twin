/**
 * @fileoverview 信息列表模块的选项表定义，供模块清单与渲染逻辑共用。
 */
import type { ConfigOption } from '@dt/contracts'

import type { ThresholdLevel } from '../../shared/thresholds'

/**
 * 从选项表提取有效取值列表。
 * @param options 配置选项列表
 */
function valuesOf<T extends string>(
  options: readonly { value: T; label: string }[],
): readonly T[] {
  return options.map((option) => option.value)
}

// 行排版模式选项表
export const LIST_ROW_LAYOUTS = [
  { value: 'stack', label: '段位编排' },
  { value: 'columns', label: '三列对齐' },
] as const satisfies readonly ConfigOption[]

/** 行排版模式取值。 */
export type ListRowLayout = (typeof LIST_ROW_LAYOUTS)[number]['value']
export const LIST_ROW_LAYOUT_VALUES = valuesOf(LIST_ROW_LAYOUTS) // 行排版模式有效值清单

// 行外壳样式选项表
export const LIST_ROW_SHELLS = [
  { value: 'plain', label: '无' },
  { value: 'divider', label: '分隔线' },
  { value: 'card', label: '卡片' },
  { value: 'accent', label: '卡片 + 左色条' },
  { value: 'edge', label: '左色边 + 底纹' },
] as const satisfies readonly ConfigOption[]

/** 行外壳样式取值。 */
export type ListRowShell = (typeof LIST_ROW_SHELLS)[number]['value']
export const LIST_ROW_SHELL_VALUES = valuesOf(LIST_ROW_SHELLS) // 行外壳样式有效值清单

// 行分隔线线型选项表
export const LIST_DIVIDER_STYLES = [
  { value: 'dotted', label: '点线' },
  { value: 'dashed', label: '虚线' },
  { value: 'solid', label: '实线' },
  { value: 'none', label: '无' },
] as const satisfies readonly ConfigOption[]

/** 行分隔线线型取值。 */
export type ListDividerStyle = (typeof LIST_DIVIDER_STYLES)[number]['value']
export const LIST_DIVIDER_STYLE_VALUES = valuesOf(LIST_DIVIDER_STYLES) // 行分隔线线型有效值清单

// 行悬停反馈选项表
export const LIST_HOVERS = [
  { value: 'none', label: '无' },
  { value: 'tint', label: '提亮' },
  { value: 'lift', label: '辉光高亮' },
] as const satisfies readonly ConfigOption[]

/** 行悬停反馈取值。 */
export type ListHover = (typeof LIST_HOVERS)[number]['value']
export const LIST_HOVER_VALUES = valuesOf(LIST_HOVERS) // 行悬停反馈有效值清单

// 列表分组形态选项表
export const LIST_GROUPINGS = [
  { value: 'none', label: '不分组' },
  { value: 'section', label: '分段组头' },
  { value: 'tabs', label: '分类页签' },
] as const satisfies readonly ConfigOption[]

/** 列表分组形态取值。 */
export type ListGrouping = (typeof LIST_GROUPINGS)[number]['value']
export const LIST_GROUPING_VALUES = valuesOf(LIST_GROUPINGS) // 列表分组形态有效值清单

// 行名文字层级选项表
export const LIST_LABEL_TONES = [
  { value: 'secondary', label: '次要' },
  { value: 'primary', label: '正文' },
  { value: 'title', label: '标题' },
  { value: 'muted', label: '弱化' },
] as const satisfies readonly ConfigOption[]

/** 行名文字层级取值。 */
export type ListLabelTone = (typeof LIST_LABEL_TONES)[number]['value']
export const LIST_LABEL_TONE_VALUES = valuesOf(LIST_LABEL_TONES) // 行名文字层级有效值清单

// 行名文字层级到主题变量的映射
export const LIST_LABEL_TONE_COLORS: Record<ListLabelTone, string> = {
  secondary: 'var(--text-secondary)',
  primary: 'var(--text-primary)',
  title: 'var(--text-title)',
  muted: 'var(--text-disabled)',
}

// 单位位置选项表
export const LIST_UNIT_PLACES = [
  { value: 'attached', label: '紧跟读数' },
  { value: 'baseline', label: '读数右侧' },
  { value: 'column', label: '独占一列' },
] as const satisfies readonly ConfigOption[]

/** 单位位置取值。 */
export type ListUnitPlace = (typeof LIST_UNIT_PLACES)[number]['value']
export const LIST_UNIT_PLACE_VALUES = valuesOf(LIST_UNIT_PLACES) // 单位位置有效值清单

// 副读数来源选项表
export const LIST_SUB_SOURCES = [
  { value: 'aux', label: '副读数 1' },
  { value: 'aux2', label: '副读数 2' },
  { value: 'aux3', label: '副读数 3' },
  { value: 'target', label: '行内目标值' },
  { value: 'text', label: '绑定文本' },
] as const satisfies readonly ConfigOption[]

/** 副读数来源取值。 */
export type ListSubSource = (typeof LIST_SUB_SOURCES)[number]['value']
export const LIST_SUB_SOURCE_VALUES = valuesOf(LIST_SUB_SOURCES) // 副读数来源有效值清单

// 徽章取值来源选项表
export const LIST_BADGE_KINDS = [
  { value: 'none', label: '不画' },
  { value: 'device', label: '设备状态' },
  { value: 'severity', label: '严重度' },
  { value: 'rule', label: '命中规则' },
] as const satisfies readonly ConfigOption[]

/** 徽章取值来源取值。 */
export type ListBadgeKind = (typeof LIST_BADGE_KINDS)[number]['value']
export const LIST_BADGE_KIND_VALUES = valuesOf(LIST_BADGE_KINDS) // 徽章取值来源有效值清单

// 徽章样式选项表
export const LIST_BADGE_STYLES = [
  { value: 'outline', label: '描边' },
  { value: 'solid', label: '实心' },
  { value: 'dot', label: '圆点' },
] as const satisfies readonly ConfigOption[]

/** 徽章样式取值。 */
export type ListBadgeStyle = (typeof LIST_BADGE_STYLES)[number]['value']
export const LIST_BADGE_STYLE_VALUES = valuesOf(LIST_BADGE_STYLES) // 徽章样式有效值清单

// 进度条形态选项表
export const LIST_METER_KINDS = [
  { value: 'none', label: '不画' },
  { value: 'bar', label: '进度条' },
] as const satisfies readonly ConfigOption[]

/** 进度条形态取值。 */
export type ListMeterKind = (typeof LIST_METER_KINDS)[number]['value']
export const LIST_METER_KIND_VALUES = valuesOf(LIST_METER_KINDS) // 进度条形态有效值清单

// 第一条进度条数据源选项表
export const LIST_METER_SOURCES = [
  { value: 'range', label: '量程占比' },
  { value: 'share', label: '全表占比' },
  { value: 'aux', label: '副读数 1' },
  { value: 'aux2', label: '副读数 2' },
  { value: 'aux3', label: '副读数 3' },
] as const satisfies readonly ConfigOption[]

/** 第一条进度条数据源取值。 */
export type ListMeterSource = (typeof LIST_METER_SOURCES)[number]['value']
export const LIST_METER_SOURCE_VALUES = valuesOf(LIST_METER_SOURCES) // 第一条进度条数据源有效值清单

// 第二条进度条数据源选项表
export const LIST_METER_SOURCE2S = [
  { value: 'none', label: '不画第二条' },
  ...LIST_METER_SOURCES,
] as const satisfies readonly ConfigOption[]

/** 第二条进度条数据源取值。 */
export type ListMeterSource2 = (typeof LIST_METER_SOURCE2S)[number]['value']
export const LIST_METER_SOURCE2_VALUES = valuesOf(LIST_METER_SOURCE2S) // 第二条进度条数据源有效值清单

// 规则判定数据源选项表
export const LIST_ALARM_ONS = [
  { value: 'value', label: '主读数' },
  { value: 'sub', label: '副读数' },
] as const satisfies readonly ConfigOption[]

/** 规则判定数据源取值。 */
export type ListAlarmOn = (typeof LIST_ALARM_ONS)[number]['value']
export const LIST_ALARM_ON_VALUES = valuesOf(LIST_ALARM_ONS) // 规则判定数据源有效值清单

// 行筛选模式选项表
export const LIST_ROW_FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'hit', label: '命中规则' },
  { value: 'alarm', label: '只看告警' },
] as const satisfies readonly ConfigOption[]

/** 行筛选模式取值。 */
export type ListRowFilter = (typeof LIST_ROW_FILTERS)[number]['value']
export const LIST_ROW_FILTER_VALUES = valuesOf(LIST_ROW_FILTERS) // 行筛选模式有效值清单

// 行排序方式选项表
export const LIST_ROW_SORTS = [
  { value: 'docOrder', label: '配置顺序' },
  { value: 'severity', label: '严重度降序' },
  { value: 'valueDesc', label: '主读数降序（排行）' },
] as const satisfies readonly ConfigOption[]

/** 行排序方式取值。 */
export type ListRowSort = (typeof LIST_ROW_SORTS)[number]['value']
export const LIST_ROW_SORT_VALUES = valuesOf(LIST_ROW_SORTS) // 行排序方式有效值清单

// 时刻来源选项表
export const LIST_TIME_SOURCES = [
  { value: 'sample', label: '采样时刻' },
  { value: 'alarmSince', label: '告警起始时刻' },
  { value: 'bound', label: '绑定文本' },
] as const satisfies readonly ConfigOption[]

/** 时刻来源取值。 */
export type ListTimeSource = (typeof LIST_TIME_SOURCES)[number]['value']
export const LIST_TIME_SOURCE_VALUES = valuesOf(LIST_TIME_SOURCES) // 时刻来源有效值清单

// 前导列内容选项表
export const LIST_LEADS = [
  { value: 'rank', label: '排行序号' },
  { value: 'none', label: '无' },
  { value: 'icon', label: '图标' },
  { value: 'badge', label: '徽章' },
] as const satisfies readonly ConfigOption[]

/** 前导列内容取值。 */
export type ListLead = (typeof LIST_LEADS)[number]['value']
export const LIST_LEAD_VALUES = valuesOf(LIST_LEADS) // 前导列内容有效值清单

// 尾列内容选项表
export const LIST_TAILS = [
  { value: 'none', label: '无' },
  { value: 'value', label: '主读数' },
  { value: 'sub', label: '副读数' },
  { value: 'badge', label: '徽章' },
  { value: 'time', label: '时刻' },
] as const satisfies readonly ConfigOption[]

/** 尾列内容取值。 */
export type ListTail = (typeof LIST_TAILS)[number]['value']
export const LIST_TAIL_VALUES = valuesOf(LIST_TAILS) // 尾列内容有效值清单

// 行内段位件选项表
export const LIST_SEGMENTS = [
  { value: 'none', label: '空' },
  { value: 'label', label: '行名' },
  { value: 'value', label: '主读数' },
  { value: 'sub', label: '副读数' },
  { value: 'badge', label: '徽章' },
  { value: 'tag', label: '分类标签' },
  { value: 'meter', label: '进度件 1' },
  { value: 'meter2', label: '进度件 2' },
  { value: 'alarmText', label: '命中文案' },
  { value: 'desc', label: '描述' },
  { value: 'time', label: '时刻' },
] as const satisfies readonly ConfigOption[]

/** 行内段位件取值。 */
export type ListSegment = (typeof LIST_SEGMENTS)[number]['value']
export const LIST_SEGMENT_VALUES = valuesOf(LIST_SEGMENTS) // 行内段位件有效值清单

// 严重度级别在徽章上的显示文案
export const LEVEL_TEXT: Record<ThresholdLevel, string> = {
  normal: '正常',
  info: '提示',
  warning: '警告',
  danger: '危急',
}

/** @fileoverview 表单与通用 UI 控件共享的尺寸、语义色、变体及数据结构契约。 */

export const DT_SIZES = ['sm', 'md', 'lg'] as const // 控件尺寸档位集合
/** 控件尺寸档位。 */
export type DtSize = (typeof DT_SIZES)[number]

export const DT_CONTROL_DEFAULT_SIZE: DtSize = 'sm' // 控件默认尺寸档位

// 控件语义意图集合
export const DT_INTENTS = [
  'primary',
  'success',
  'warning',
  'danger',
  'info',
  'neutral',
] as const
/** 控件语义意图。 */
export type DtIntent = (typeof DT_INTENTS)[number]

// 按钮外观变体集合
export const DT_BUTTON_VARIANTS = ['solid', 'soft', 'ghost', 'outline'] as const
/** 按钮外观变体。 */
export type DtButtonVariant = (typeof DT_BUTTON_VARIANTS)[number]

// 各尺寸档位下控件内嵌图标边长（px）
export const DT_CONTROL_ICON_PX: Record<DtSize, number> = {
  sm: 14,
  md: 16,
  lg: 18,
}

/** 表格与数据视图的列定义。 */
export interface DtTableColumn {
  /** 列标识及单元格插槽后缀。 */
  key: string
  label: string
  /** 列宽 CSS 长度值。 */
  width?: string
  align?: 'left' | 'center' | 'right'
  /** 是否支持触发服务端排序事件。 */
  sortable?: boolean
  /** 横向滚动时固定在首列或末列，或显式禁用固定。 */
  sticky?: 'start' | 'end' | false
}

/** 表格当前排序状态。 */
export interface DtTableSort {
  key: string
  desc: boolean
}

// 卡片视图中的字段展示角色集合
export const DT_DATA_CARD_ROLES = [
  'title',
  'meta',
  'actions',
  'field',
  'hidden',
] as const
/** 卡片视图中的字段展示角色。 */
export type DtDataCardRole = (typeof DT_DATA_CARD_ROLES)[number]

/** 支持表格与卡片双视图切换的列定义。 */
export interface DtDataColumn extends DtTableColumn {
  card?: DtDataCardRole
}

export const DT_DATA_VIEW_MODES = ['table', 'card'] as const // 数据视图模式集合
/** 数据视图展示模式。 */
export type DtDataViewMode = (typeof DT_DATA_VIEW_MODES)[number]

/** 数据视图空状态展示文案与图标配置。 */
export interface DtDataViewEmpty {
  title?: string | undefined
  hint?: string | undefined
  /** 已注册的图标名称。 */
  icon?: string | undefined
}

/** 分段切换器选项配置。 */
export interface DtSegmentedOption {
  value: string
  label: string
  /** 已注册的图标名称。 */
  icon?: string
  /** 是否仅展示图标并将文字用于无障碍读屏。 */
  iconOnly?: boolean
}

// 分段切换器外观变体集合
export const DT_SEGMENTED_VARIANTS = ['control', 'tabs'] as const
/** 分段切换器外观变体（控件切换或页签切换）。 */
export type DtSegmentedVariant = (typeof DT_SEGMENTED_VARIANTS)[number]

/** 下拉选择框选项配置。 */
export interface DtSelectOption {
  value: string
  label: string
  disabled?: boolean
}

/** 动作菜单项配置。 */
export interface DtMenuItem {
  value: string
  label: string
  /** 已注册的图标名称。 */
  icon?: string
  disabled?: boolean
  /** 是否标记为危险不可逆操作。 */
  danger?: boolean
}

// 工具栏主轴对齐方式集合
export const DT_TOOLBAR_ALIGNS = ['start', 'end', 'between'] as const
/** 工具栏主轴对齐方式。 */
export type DtToolbarAlign = (typeof DT_TOOLBAR_ALIGNS)[number]

// 工具栏溢出提示强调级别集合
export const DT_TOOLBAR_ATTENTIONS = ['primary', 'warning', 'danger'] as const
/** 工具栏溢出提示强调级别。 */
export type DtToolbarAttention = (typeof DT_TOOLBAR_ATTENTIONS)[number]

/** 支持优先级自动溢出的工具栏条目配置。 */
export interface DtToolbarItem {
  /** 唯一标识及插槽后缀。 */
  id: string
  /** 溢出浮层与提示中展示的名称。 */
  label: string
  /** 溢出优先级，数值越小越优先保留在工具栏。 */
  priority?: number | undefined
  /** 工具栏与溢出面板中的逻辑分组名称。 */
  group?: string | undefined
  /** 是否始终固定在工具栏而不被溢出收纳。 */
  pinned?: boolean | undefined
  /** 是否始终收纳在溢出面板内。 */
  overflowOnly?: boolean | undefined
  /** 已注册的图标名称。 */
  icon?: string | undefined
  /** 溢出面板中展示的快捷键标注。 */
  shortcut?: string | undefined
  /** 补充说明或禁用原因文案。 */
  description?: string | undefined
  disabled?: boolean | undefined
  danger?: boolean | undefined
  /** 被收纳后在溢出触发器上透出的强调提示级别。 */
  attention?: DtToolbarAttention | undefined
  /** 点击后是否保持溢出面板展开。 */
  keepOpen?: boolean | undefined
  /** 首次布局测量前的预估最小宽度（px）。 */
  minWidth?: number | undefined
}

/** 单选组选项配置。 */
export interface DtRadioOption {
  value: string
  label: string
  disabled?: boolean
}

/** 数字输入控件的取值范围与精度配置。 */
export interface DtNumberRange {
  min?: number
  max?: number
  /** 步进增减量，默认 1。 */
  step?: number
  /** 舍入保留的小数位数。 */
  precision?: number
}

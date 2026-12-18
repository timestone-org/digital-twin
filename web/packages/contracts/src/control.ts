/**
 * @fileoverview 表单原语的共用轴：尺寸档、语义色、按钮变体。
 * 取值与 @dt/tokens 的 --ctl-* 变量交叉锁定，见 packages/ui 的契约测试。
 */

export const DT_SIZES = ['sm', 'md', 'lg'] as const
export type DtSize = (typeof DT_SIZES)[number]

export const DT_CONTROL_DEFAULT_SIZE: DtSize = 'sm'

export const DT_INTENTS = [
  'primary',
  'success',
  'warning',
  'danger',
  'info',
  'neutral',
] as const
export type DtIntent = (typeof DT_INTENTS)[number]

export const DT_BUTTON_VARIANTS = ['solid', 'soft', 'ghost', 'outline'] as const
export type DtButtonVariant = (typeof DT_BUTTON_VARIANTS)[number]

/** 控件内嵌图标边长（px），三档与 --ctl-icon-* 同值。 */
export const DT_CONTROL_ICON_PX: Record<DtSize, number> = {
  sm: 14,
  md: 16,
  lg: 18,
}

/**
 * 表格 / 数据视图的列定义。
 *
 * ⚠ 放在 contracts 而不是随组件导出：`.vue` 里 `export interface` 只有
 * vue-tsc 认得，typescript-eslint 解析不出来，消费方一律报 unsafe-any。
 */
export interface DtTableColumn {
  /** 列标识，同时是插槽名 `cell-<key>` 的后缀。 */
  key: string
  label: string
  /** 任意 CSS 长度，落到 `<col>` 上。 */
  width?: string
  align?: 'left' | 'center' | 'right'
  /** 可排序。排序**不在组件内做**，只抛事件——数据通常在服务端分页。 */
  sortable?: boolean
  /**
   * 横向滚动时贴边不动。⚠ 只认首列 `start`、末列 `end`：中间列贴边要知道
   * 前面各列的实际宽度，算不出来就会盖住相邻列。`false` 显式关掉
   * DtDataView 给操作列的缺省贴右。
   */
  sticky?: 'start' | 'end' | false
}

/** 排序态。`null` 表示用调用方的默认序。 */
export interface DtTableSort {
  key: string
  desc: boolean
}

/** 卡片视图里的角色。缺省 `field`：渲染成「标签 + 取值」的一行。 */
export const DT_DATA_CARD_ROLES = [
  'title',
  'meta',
  'actions',
  'field',
  'hidden',
] as const
export type DtDataCardRole = (typeof DT_DATA_CARD_ROLES)[number]

export interface DtDataColumn extends DtTableColumn {
  card?: DtDataCardRole
}

export const DT_DATA_VIEW_MODES = ['table', 'card'] as const
export type DtDataViewMode = (typeof DT_DATA_VIEW_MODES)[number]

/**
 * 列表空着时说什么。两种空必须分开：筛出来是空的那一种，不许留「去新建」
 * 一类的引导——那时候用户要的是改条件，照着引导走只会建出重复的东西。
 */
export interface DtDataViewEmpty {
  title?: string | undefined
  hint?: string | undefined
  /** 已在 DtIcon 注册表登记的名字；缺省沿用 DtPageState 的空态图标。 */
  icon?: string | undefined
}

export interface DtSegmentedOption {
  value: string
  label: string
  /** 已在 DtIcon 注册表登记的名字；缺省则只显示文字。 */
  icon?: string
  /** 只给图标、文字仅供读屏。密集工具条里用。 */
  iconOnly?: boolean
}

/**
 * 分段切换器的两种长相。它们表达的是两件不同的事，别按好看与否挑：
 *
 * - `control`：**同一块内容换个呈现或参数**（表格↔卡片、坐标刻度、吸附模式）。
 *   长成一个凹槽里浮着选中块的控件——它是控件，与旁边的按钮、下拉同属一排。
 * - `tabs`：**切的是不同内容块**（页内分区）。长成一条页签，与
 *   `AppTabNav`（那条走 RouterLink 的导航页签）同一套观感。
 *
 * ⚠ 一个页面里同时出现两种长相不是问题，前提是它们表达的确实是两件事；
 * 真正的问题是同一件事在两个页面上长得不一样。
 */
export const DT_SEGMENTED_VARIANTS = ['control', 'tabs'] as const
export type DtSegmentedVariant = (typeof DT_SEGMENTED_VARIANTS)[number]

export interface DtSelectOption {
  value: string
  label: string
  disabled?: boolean
}

/**
 * 动作菜单的一项。
 * ⚠ 与 `DtSelectOption` 分开：菜单项是**动作**（可以是危险动作、可以带图标），
 * 下拉项是**取值**，两者的读屏语义与可长出的字段都不一样。
 */
export interface DtMenuItem {
  value: string
  label: string
  /** 已在 DtIcon 注册表登记的名字。 */
  icon?: string
  disabled?: boolean
  /** 删除、停用这类不可逆动作，渲染成危险色。 */
  danger?: boolean
}

export const DT_TOOLBAR_ALIGNS = ['start', 'end', 'between'] as const
export type DtToolbarAlign = (typeof DT_TOOLBAR_ALIGNS)[number]

export const DT_TOOLBAR_ATTENTIONS = ['primary', 'warning', 'danger'] as const
export type DtToolbarAttention = (typeof DT_TOOLBAR_ATTENTIONS)[number]

/**
 * 优先级溢出工具栏的一项声明。
 * ⚠ 放在 contracts 而不是随组件导出，避免 typescript-eslint 解析 `.vue` 导出接口报 unsafe-any。
 */
export interface DtToolbarItem {
  /** 唯一标识，同时决定具名插槽 `item-<id>` 与 `overflow-<id>`。 */
  id: string
  /** 中文名称，用于溢出浮层展示与触发器提示。 */
  label: string
  /** 溢出优先级：数字越小越优先留在工具栏，缺省 50。 */
  priority?: number | undefined
  /** 逻辑分组名：相邻不同组间自动插入竖分隔线，溢出面板内按组归类。 */
  group?: string | undefined
  /** 永远留在工具栏、不参与溢出收纳。 */
  pinned?: boolean | undefined
  /** 始终收纳在溢出面板内（用于把原生「更多操作」与动态溢出合并为一个入口）。 */
  overflowOnly?: boolean | undefined
  /** 已在 DtIcon 注册表登记的图标名。 */
  icon?: string | undefined
  /** 可选快捷键标注（如 `⌘S`），显示在溢出面板行尾。 */
  shortcut?: string | undefined
  /** 补充说明或禁用原因，在溢出面板作为辅助文案展示。 */
  description?: string | undefined
  disabled?: boolean | undefined
  danger?: boolean | undefined
  /** 告警或激活强调态：该项被收纳进溢出面板时，在溢出触发器上透出对应语义提示。 */
  attention?: DtToolbarAttention | undefined
  /** 点击后保持溢出面板展开（适合面板内自定义切换/微调控件）。 */
  keepOpen?: boolean | undefined
  /** 首次测量前的预估宽度（px），避免窄屏首帧过度超宽。 */
  minWidth?: number | undefined
}

/** 单选组的选项。与 `DtSelectOption` 同形但不共用：下拉会长出分组，单选不会。 */
export interface DtRadioOption {
  value: string
  label: string
  disabled?: boolean
}

/**
 * 数字输入的取值域。聚成一个对象而不是四个 prop：
 * 它们总是一起给，分开写会把 `DtNumberInput` 的 props 数推过上限。
 */
export interface DtNumberRange {
  min?: number
  max?: number
  /** 步进按钮与方向键的增减量，缺省 1。 */
  step?: number
  /** 落定时保留的小数位；缺省不做定点舍入。 */
  precision?: number
}

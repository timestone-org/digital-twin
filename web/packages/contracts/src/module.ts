/** @fileoverview 大屏模块系统契约，定义配置字段、绑定槽、模块清单与渲染组件属性。 */
import type { Component } from 'vue'

import type { ChromeKey } from './chrome'
import type { BindingView } from './dashboard'
import type { InteractionEventName } from './interaction'

// 配置字段控件类型列表
export const CONFIG_FIELD_TYPES = [
  'string',
  'textarea',
  'number',
  'boolean',
  'enum',
  'color',
  'range',
  'array',
  'object',
  'font',
  'style',
  'image',
  'json',
  'dashboard-ref',
  'report-template',
] as const
/** 配置字段控件类型。 */
export type ConfigFieldType = (typeof CONFIG_FIELD_TYPES)[number]

// 各配置字段类型的数据形状说明
export const CONFIG_FIELD_TYPE_DOCS: Readonly<Record<ConfigFieldType, string>> =
  {
    string:
      '单行文本。写 JSON 字符串；`placeholder` 只是输入框提示，不是缺省值。',
    textarea:
      '多行文本。与 string 同为字符串，差别只在控件；换行就是字符串里的换行符。',
    number:
      '数字输入框。写 JSON number（不是数字串）。有 `min`/`max` 时越界的值渲染时会被夹回去——面板上拖不到，写进去也不生效。',
    boolean:
      '开关。只认真正的 `true` / `false`；`"true"` 这种字符串一律按 false 处理，且不报错。',
    enum: '下拉单选。值必须逐字等于 `options[].value` 里的某一个（`label` 只是界面文案，别写它）；名单外的值渲染时静默回落缺省档。',
    color:
      'CSS 颜色。优先写主题变量 `var(--accent-primary)` 这类引用——写死色值的节点换肤时不跟着变。留空多半表示「跟随主题/继承」，看该字段的 `help`。',
    range:
      '滑杆。值与 number 同为 JSON number，受 `min`/`max`/`step` 约束；差别只在控件。',
    array:
      '可增删的行列表。值是对象数组，每个对象按 `item_schema` 的字段构成，缺的字段渲染时按各自的 `default` 兜底。`min_items`/`max_items` 是行数上下限。⚠ 数组配置项与数据槽的行号一一对应：删中间一项，其后每一行的绑定都会改喂前一项。',
    object:
      '子表单。值是对象，键按 `fields` 构成。⚠ `fields` 缺席的 object 由整页子编辑器接管（见 `sub_editor`），它的内部形状不在清单里——不许照猜着往里写，写进去多半渲染不出来。',
    font: '字体组。值是对象，键可缺席，缺席即「跟随主题」：`family` / `size`（设计像素） / `weight` / `letterSpacing` / `color`。',
    style:
      '样式槽。值是对象，键可缺席，缺席即「不写这条样式」：`color` / `background` / `border` / `borderRadius` / `boxShadow` / `padding` / `opacity`。',
    image:
      '图。值是字符串，三种写法各走一条画法：素材引用 `asset:<id>`（推荐，换部署不失效）、图片地址 `https://…`、或一整条 CSS background 值（`linear-gradient(…)` / `url(…)` / `var(…)`）。⚠ 把渐变填成图片地址只会得到一个碎图图标。',
    json: '自由 JSON。值是任意 JSON；模块自己解释它的形状，清单说不出更多。',
    'dashboard-ref':
      '大屏引用。值是目标大屏的句柄字符串，不是大屏标题、也不是节点 id。',
    'report-template':
      '报告模板编码引用。值是报告模板的 code 字符串（如 energy_monthly）；留空字符串表示跨全部模板读取最新成功报告。',
  }

// 配置字段在两列栅格中的跨列宽度选项
export const CONFIG_FIELD_SPANS = ['half', 'full'] as const
/** 配置字段跨列宽度。 */
export type ConfigFieldSpan = (typeof CONFIG_FIELD_SPANS)[number]

/** 枚举类型配置字段的可选项。 */
export interface ConfigOption {
  value: unknown
  label: string
}

/** 控制配置字段显示条件的规则。 */
export interface ConfigFieldCondition {
  key: string
  in: unknown[]
  scope?: 'root'
}

/** 单个配置字段定义，支持数组与对象嵌套。 */
export interface ConfigField {
  key: string
  label: string
  type: ConfigFieldType
  /** 未配置时的默认回退值。 */
  default?: unknown
  options?: ConfigOption[]
  placeholder?: string
  /** 属性面板分段标题。 */
  group?: string
  /** 字段帮助说明文案。 */
  help?: string
  span?: ConfigFieldSpan
  when?: ConfigFieldCondition
  min?: number
  max?: number
  step?: number
  /** 数组类型字段的行子字段定义。 */
  itemSchema?: ConfigField[]
  /** 数组类型字段用作行标题的子字段键。 */
  itemLabelKey?: string
  minItems?: number
  maxItems?: number
  /** 对象类型字段的子表单字段定义。 */
  fields?: ConfigField[]
}

/** 字体类型配置字段的值结构。 */
export interface FontValue {
  family?: string
  /** 设计坐标系字号像素值。 */
  size?: number
  weight?: number | string
  letterSpacing?: number
  color?: string
}

/** 样式槽配置字段的值结构。 */
export interface StyleSlotValue {
  color?: string
  background?: string
  border?: string
  borderRadius?: number
  boxShadow?: string
  padding?: string
  opacity?: number
}

// 绑定槽期望的数据类型列表
export const BINDING_DATA_TYPES = [
  'number',
  'boolean',
  'string',
  'enum',
] as const
/** 绑定槽期望的数据类型。 */
export type BindingDataType = (typeof BINDING_DATA_TYPES)[number]

// 各绑定数据类型的语义说明
export const BINDING_DATA_TYPE_DOCS: Readonly<Record<BindingDataType, string>> =
  {
    number:
      '数值。状态码、档位这类「数字编码的枚举」也走这一档——原样进来由模块自己分档。',
    boolean:
      '真假。⚠ 工控点位的开关量多半是 0/1 数值而不是 JSON 布尔，模块按「非 0 即真」判。',
    string: '文本。后端推来的成品文案、时间文本这类。',
    enum: '数值 → 文案的映射档，必须与 `enum_map` 同时声明；没有 `enum_map` 的槽不要用这一档。',
  }

/** 模块声明的数据绑定槽位。 */
export interface BindingSpec {
  /** 绑定槽键名。 */
  key: string
  label: string
  dataType: BindingDataType
  /** 是否必绑，未配置来源时标记为未绑定状态。 */
  isRequired?: boolean
  /** 枚举数值字符串到显示文案的映射。 */
  enumMap?: Record<string, string>
  /** 是否为可对应多行的数组槽。 */
  isArray?: boolean
  /** 数组槽的行是否固定对应配置中的实体项。 */
  isEntityPinned?: boolean
  /** 数组槽每行的子绑定槽定义。 */
  arrayFields?: BindingSpec[]
  /** 是否除当前标量外还提供历史时序数据。 */
  isTimeSeries?: boolean
}

/** 数组绑定槽某一行对应的实体显示信息。 */
export interface BindingRowLabel {
  /** 面向用户的实体名称。 */
  title: string
  /** 与实体清单一致的稳定标识，无标识时为空串。 */
  id: string
}

// 模块外框呈现模式列表
export const MODULE_CHROMES = ['card', 'bare'] as const
/** 模块外框呈现模式。 */
export type ModuleChrome = (typeof MODULE_CHROMES)[number]

// 模块停靠区域列表
export const MODULE_REGIONS = ['header', 'footer'] as const
/** 模块停靠区域。 */
export type ModuleRegion = (typeof MODULE_REGIONS)[number]

/** 模块放入画布时的默认与最小尺寸（设计像素）。 */
export interface ModuleDefaultSize {
  width: number
  height: number
  /** 最小缩放尺寸，缺省不限制。 */
  minWidth?: number
  minHeight?: number
}

/** 模块级配置预设，应用时按顶层键浅合并到节点配置。 */
export interface ConfigPreset {
  /** 稳定预设标识。 */
  id: string
  /** 预设按钮文案。 */
  label: string
  /** 预设效果简要说明。 */
  hint?: string
  /** 需浅合并进配置的字段集合。 */
  config: Record<string, unknown>
}

/** 编辑器设计态演示配置与模拟绑定值。 */
export interface ModulePreview {
  /** 未配置字段的演示配置。 */
  config?: Record<string, unknown>
  /** 未绑定槽位的演示值。 */
  values?: Record<string, unknown>
}

/** 接管指定配置键的整页子编辑器声明。 */
export interface ModuleSubEditor {
  /** 由子编辑器接管的配置键名。 */
  configKey: string
  /** 目标子编辑器路由名。 */
  routeName: string
  /** 入口按钮文案。 */
  label: string
  /** 入口旁的说明文案。 */
  hint?: string
}

/** 子编辑器接管配置段的只读摘要条目。 */
export interface ModuleSubEditorSummaryItem {
  label: string
  value: string
  /** 可选素材引用标识。 */
  assetRef?: string
  /** 可选模型特效引用。 */
  modelEffectRef?: { assetRef: string; effectId: string }
  intent?: 'neutral' | 'info' | 'success' | 'warning'
}

/** 模块注册清单与元数据定义。 */
export interface ModuleManifest {
  /** 模块唯一类型标识。 */
  type: string
  displayName: string
  /** 模块库分类标签。 */
  category: string
  /** 面向检索与 AI 助手的模块用途说明。 */
  description?: string
  /** 模块库图标注册名。 */
  icon?: string
  /** 模块库搜索别名列表。 */
  keywords?: string[]
  defaultSize: ModuleDefaultSize
  configSchema: ConfigField[]
  /** 跨字段配置校验回调，返回阻止保存的问题列表。 */
  validateConfig?: (config: Record<string, unknown>) => readonly string[]
  /** 配置与绑定的联合校验回调，返回问题列表。 */
  validateBindings?: (
    config: Record<string, unknown>,
    bindings: readonly BindingView[],
  ) => readonly string[]
  /** 生成子编辑器接管配置段的只读摘要条目。 */
  subEditorSummary?: (
    config: Record<string, unknown>,
    bindings: readonly BindingView[],
  ) => readonly ModuleSubEditorSummaryItem[]
  /** 属性面板顶部展示的配置预设列表。 */
  configPresets?: ConfigPreset[]
  /** 是否在预设选项中展示外观缩略图。 */
  showPresetThumbnails?: boolean
  /** 属于业务内容而非外观样式的顶层配置键列表。 */
  contentKeys?: readonly string[]
  /** 创建节点时的初始配置模板。 */
  defaultConfig?: Record<string, unknown>
  bindings: BindingSpec[]
  /** 默认外框呈现模式。 */
  chrome?: ModuleChrome
  /** 是否允许在属性面板调整统一卡片外观。 */
  chromeConfigurable?: boolean
  /** 模块自身不支持的统一卡片外观键列表。 */
  unsupportedChromeKeys?: readonly ChromeKey[]
  /** 模块可能触发的联动事件集合。 */
  interactionEvents?: readonly InteractionEventName[]
  /** 选择类模块进场时应高亮的联动值。 */
  initialSelection?: (
    config: Record<string, unknown>,
    activeValue: string,
  ) => string | undefined
  /** 模块是否自行触发联动事件。 */
  emitsInteractions?: boolean
  /** 是否由宿主接管整块区域的点击与键盘联动事件。 */
  hostClickable?: boolean
  /** 是否为可容纳子节点的容器模块。 */
  isContainer?: boolean
  /** 模块是否自行展示各绑定槽的取数状态。 */
  ownsStatusDisplay?: boolean
  /** 复杂配置对应的整页子编辑器声明。 */
  subEditor?: ModuleSubEditor
  /**
   * 返回数组绑定槽各行对应的实体标签映射。
   * @param config 节点配置对象
   */
  bindingRowLabels?: (
    config: Record<string, unknown>,
  ) => Readonly<Record<string, BindingRowLabel>>
  /**
   * 返回实体固定型数组绑定槽各应具备的行数。
   * @param config 节点配置对象
   */
  bindingRowCounts?: (
    config: Record<string, unknown>,
  ) => Readonly<Record<string, number>>
  region?: ModuleRegion
  /** 清单版本号，默认 1。 */
  version?: number
  /** 替代当前模块的新模块类型标识。 */
  replacedBy?: string
  /** 编辑器设计态预览配置。 */
  preview?: ModulePreview
  /** 等待渲染组件加载时的提示标题。 */
  loadingTitle?: string
  /** 异步加载模块渲染组件。 */
  component: () => Promise<{ default: Component }>
}

/**
 * 提取模块清单中属于外观样式的顶层配置键，保留原始声明顺序。
 * @param manifest 模块清单
 */
export function styleKeysOf(manifest: {
  configSchema: readonly ConfigField[]
  contentKeys?: readonly string[]
}): string[] {
  const content = new Set(manifest.contentKeys ?? [])
  return manifest.configSchema
    .map((field) => field.key)
    .filter((key) => !content.has(key))
}

// 模块运行状态枚举列表
export const MODULE_STATUSES = [
  'loading',
  'connected',
  'stale',
  'empty',
  'unbound',
  'error',
] as const
/** 模块运行状态。 */
export type ModuleStatus = (typeof MODULE_STATUSES)[number]

// 实时通道连接状态枚举列表
export const MODULE_CONNECTION_STATES = [
  'connecting',
  'open',
  'reconnecting',
  'closed',
  'error',
] as const
/** 实时通道连接状态。 */
export type ModuleConnectionState = (typeof MODULE_CONNECTION_STATES)[number]

/** 单个绑定槽的取数状态元数据。 */
export interface ModuleSlotMeta {
  state: 'ok' | 'pending' | 'error'
  /** 处于 error 状态时的失败原因。 */
  message?: string
  /** 采样或台账桶起始时间（UTC 毫秒）。 */
  timestampMs?: number
  /** 该采样是否依赖实时通道。 */
  dependsOnRealtime?: boolean
  /** 历史序列是否因达到上限而被截断。 */
  isTruncated?: boolean
  /** 序列被截断的一端方向。 */
  truncatedSide?: 'early' | 'late'
  /** 数据是否来自陈旧降级路径。 */
  isStale?: boolean
}

/** 运行时透传给模块渲染组件的状态元数据。 */
export interface ModuleMeta {
  status?: ModuleStatus
  /** 节点唯一标识。 */
  nodeId?: string
  /** 各绑定槽的取数状态结论，键为 fieldKey。 */
  slots?: Readonly<Record<string, ModuleSlotMeta>>
  /** 当前数据的采样时间戳（UTC 毫秒）。 */
  valueTimeMs?: number
  /** 处于 error 状态时的错误说明。 */
  errorMessage?: string
  /** 实时通道连接状态。 */
  connectionState?: ModuleConnectionState
  /** 当前节点是否配置了对外联动规则。 */
  interactive?: boolean
  /** 根据联动规则推导的当前选中值。 */
  activeValue?: string
  /** 页面切换期间是否保持已展示页面的选中值。 */
  holdActiveValue?: boolean
}

/** 模块渲染组件接收的标准属性。 */
export interface ModuleComponentProps {
  /** 节点配置对象。 */
  config: Record<string, unknown>
  /** 求值后的绑定数据映射。 */
  values: Record<string, unknown>
  meta?: ModuleMeta
}

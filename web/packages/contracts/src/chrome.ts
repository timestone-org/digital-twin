/** @fileoverview 卡片外观（chrome）键词汇表、读数字体目录与校验函数。 */

/** 卡片外观键的取值类型。 */
export type ChromeKeyType =
  /** CSS 颜色值。 */
  | 'color'
  /** 数值或数字字符串。 */
  | 'number'
  /** 布尔开关值。 */
  | 'boolean'
  /** 白名单内的枚举字符串。 */
  | 'enum'
  /** 上、左右、下三值数字数组。 */
  | 'number3'

/** 单个卡片外观键的类型与合法值规格。 */
export interface ChromeKeySpec {
  key: string
  type: ChromeKeyType
  /** 枚举类型的合法值白名单（不包含未设置状态）。 */
  values?: readonly string[]
}

/** 大屏读数字体选项。 */
export interface DashboardDigitFontOption {
  value: string
  label: string
  cssVariable: string
}

// 大屏支持的读数字体选项目录
export const DASHBOARD_DIGIT_FONT_OPTIONS = [
  {
    value: 'harmony',
    label: '默认字体',
    cssVariable: '--font-family-harmony',
  },
  {
    value: 'ds-digital',
    label: 'DS-Digital',
    cssVariable: '--font-family-ds-digital',
  },
] as const satisfies readonly DashboardDigitFontOption[]

/** 大屏读数字体标识。 */
export type DashboardDigitFont =
  (typeof DASHBOARD_DIGIT_FONT_OPTIONS)[number]['value']

/**
 * 将读数字体标识解析为 CSS 字体族变量引用，未知值返回 undefined。
 * @param value 待解析的字体标识
 */
export function dashboardDigitFontFamily(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const option = DASHBOARD_DIGIT_FONT_OPTIONS.find(
    (candidate) => candidate.value === value,
  )
  return option === undefined ? undefined : `var(${option.cssVariable})`
}

// 边框样式的合法值集合
const BORDER_STYLE_VALUES = [
  'solid',
  'glow',
  'double',
  'dashed',
  'bracket',
  'cut',
  'breathe',
  'glass',
  'none',
] as const

// 全部卡片外观键规格列表（按属性面板分组顺序排列）
export const CHROME_KEYS = [
  { key: 'borderStyle', type: 'enum', values: BORDER_STYLE_VALUES }, // 边框样式
  { key: 'bg', type: 'color' }, // 卡片背景
  { key: 'border', type: 'color' }, // 边框色
  { key: 'borderHover', type: 'color' }, // 悬停边框色
  { key: 'cornerColor', type: 'color' }, // 角标色
  { key: 'panelSkewX', type: 'number' }, // 面板 X 轴倾斜
  { key: 'panelSkewY', type: 'number' }, // 面板 Y 轴倾斜
  { key: 'panelYaw', type: 'number' }, // 面板偏航角
  { key: 'panelAngle', type: 'number' }, // 面板倾角
  { key: 'radius', type: 'number' }, // 圆角
  { key: 'corners', type: 'boolean' }, // 四角辉光
  { key: 'showTitle', type: 'boolean' }, // 显示标题
  { key: 'titleColor', type: 'color' }, // 标题色
  { key: 'borderPulse', type: 'boolean' }, // 呼吸描边
  { key: 'borderPulseDuration', type: 'number' }, // 呼吸周期（秒）
  {
    key: 'borderSide',
    type: 'enum',
    values: ['top', 'bottom', 'left', 'right'],
  }, // 描边边数
  { key: 'cornerStyle', type: 'enum', values: ['bracket', 'dot'] }, // 角标形状
  { key: 'cornerSize', type: 'number' }, // 角标尺寸
  { key: 'cornerGlow', type: 'number' }, // 角标辉光
  { key: 'cornerOpacity', type: 'number' }, // 角标透明度
  { key: 'cornerOffset', type: 'number' }, // 角标偏移
  { key: 'titleAlign', type: 'enum', values: ['bottom'] }, // 标题纵向对齐
  { key: 'titlePadding', type: 'number3' }, // 标题内边距
  { key: 'titleGap', type: 'number' }, // 竖条与文字间距
  { key: 'titleFontSize', type: 'number' }, // 标题字号
  {
    key: 'titleFontWeight',
    type: 'enum',
    values: ['400', '500', '600', '700'],
  }, // 标题字重
  { key: 'titleLetterSpacing', type: 'number' }, // 标题字距
  { key: 'titleBarWidth', type: 'number' }, // 竖条宽度
  { key: 'titleBarFull', type: 'boolean' }, // 竖条贯穿整行
  { key: 'titleBarRadius', type: 'number' }, // 竖条圆角
  { key: 'titleBarGlow', type: 'number' }, // 竖条辉光
  { key: 'titleBarColor', type: 'color' }, // 竖条颜色
  { key: 'titleBarColorAlt', type: 'color' }, // 竖条脉动辅色
  { key: 'titlePulse', type: 'boolean' }, // 标题脉动
  { key: 'titlePulseDuration', type: 'number' }, // 脉动周期（秒）
  {
    key: 'titleRule',
    type: 'enum',
    values: ['none', 'line', 'hatch', 'ribbon'],
  }, // 标题右侧装饰带
  { key: 'titleRuleHeight', type: 'number' }, // 装饰带高度
  { key: 'titleRuleOpacity', type: 'number' }, // 装饰带透明度
  {
    key: 'fontFamily',
    type: 'enum',
    values: ['sans', 'display', 'mono'],
  }, // 正文字体
  {
    key: 'digitFont',
    type: 'enum',
    values: DASHBOARD_DIGIT_FONT_OPTIONS.map((option) => option.value),
  }, // 读数字体
  { key: 'fontSize', type: 'number' }, // 正文字号
  { key: 'textColor', type: 'color' }, // 正文字色
  { key: 'contentPadding', type: 'number' }, // 卡片内边距
  { key: 'backdropBlur', type: 'number' }, // 毛玻璃模糊
  { key: 'hoverLift', type: 'number' }, // 悬停上浮
  { key: 'hoverGlow', type: 'boolean' }, // 悬停辉光
] as const satisfies readonly ChromeKeySpec[]

/** 合法卡片外观键名的联合类型。 */
export type ChromeKey = (typeof CHROME_KEYS)[number]['key']

/** 卡片外观配置对象（缺省键表示未设置）。 */
export type CardChrome = Partial<Record<ChromeKey, unknown>>

// 已登记卡片外观键名集合
const CHROME_KEY_SET = new Set<string>(CHROME_KEYS.map((spec) => spec.key))

/**
 * 判断键名是否属于已登记的卡片外观键。
 * @param key 待判定的键名
 */
export function isChromeKey(key: string): key is ChromeKey {
  return CHROME_KEY_SET.has(key)
}

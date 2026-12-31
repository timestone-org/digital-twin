/** @fileoverview 卡片外观配置字段的声明表与过滤工具，供属性面板与样式库共用。 */
import {
  DASHBOARD_DIGIT_FONT_OPTIONS,
  isChromeKey,
  type CardChrome,
  type ChromeKey,
  type DtNumberRange,
  type DtSelectOption,
  type ModuleChrome,
} from '@dt/contracts'
import {
  CARD_BORDER_STYLE_OPTIONS,
  bareBorderClasses,
  normalizeCardBorderStyle,
} from '@dt/runtime'

/**
 * 以受控键名遍历卡片外观配置对象（保留显式 undefined 键）。
 * @param bag 外观配置对象
 */
export function chromeEntries(bag: CardChrome): [ChromeKey, unknown][] {
  return Object.entries(bag).filter((entry): entry is [ChromeKey, unknown] =>
    isChromeKey(entry[0]),
  )
}

/** 单条可配置的卡片外观字段描述。 */
export interface CardField {
  key: ChromeKey
  label: string
  kind: 'bool' | 'num' | 'enum' | 'color' | 'pad3'
  /** 平台默认值为开启状态时置为 true。 */
  defaultOn?: boolean
  /** 未设置时展示的平台默认值占位提示。 */
  placeholder?: string
  range?: DtNumberRange
  options?: readonly DtSelectOption[]
  /** 简短字段说明或单位。 */
  hint?: string
  /** 详细帮助说明文本。 */
  help?: string
}

const UNIT_HINT = /^(px|秒)(?:，(.+))?$/ // 提示行单位前缀匹配规则

/**
 * 将提示文本开头的单位并入字段标签，返回调整后的标签与剩余提示。
 * @param field 外观字段描述
 */
export function unitLabelled(field: CardField): {
  label: string
  hint: string | undefined
} {
  const matched = UNIT_HINT.exec(field.hint ?? '')
  if (matched === null) return { label: field.label, hint: field.hint }
  return { label: `${field.label} (${matched[1] ?? ''})`, hint: matched[2] }
}

// 可选边框样式列表
const BORDER_STYLE_OPTIONS: readonly DtSelectOption[] = [
  { value: '', label: '跟随平台默认' },
  ...CARD_BORDER_STYLE_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
  })),
]

// 卡片表面与显示开关字段
const COMMON_FIELDS: readonly CardField[] = [
  {
    key: 'bg',
    label: '卡片背景',
    kind: 'color',
    help: '可选择颜色，或输入 CSS 颜色与主题变量。',
  },
  {
    key: 'panelAngle',
    label: '面板旋转',
    kind: 'num',
    range: { min: -6, max: 6, step: 0.5 },
    hint: '°',
    help: '绕中心旋转面板。两侧可设置相反角度，请为旋转后的边缘留出空间。',
  },
  {
    key: 'panelSkewY',
    label: '纵向斜切',
    kind: 'num',
    range: { min: -15, max: 15, step: 0.1 },
    hint: '°',
    help: '正值让右端下降、负值让右端上升。左右侧边保持竖直，可直接形成平行四边形。',
  },
  {
    key: 'panelSkewX',
    label: '横向斜切',
    kind: 'num',
    range: { min: -15, max: 15, step: 0.1 },
    hint: '°',
    help: '正值使底边向右错开，负值向左错开。',
  },
  {
    key: 'panelYaw',
    label: '侧向透视',
    kind: 'num',
    range: { min: -30, max: 30, step: 0.5 },
    hint: '°',
    help: '绕竖轴转动。正值让右边远离观众，负值让左边远离观众；与斜切组合可形成朝向中央的两翼。',
  },
  {
    key: 'radius',
    label: '圆角',
    kind: 'num',
    placeholder: '8',
    range: { min: 0, max: 60 },
    hint: 'px',
  },
  {
    key: 'contentPadding',
    label: '卡片内边距',
    kind: 'num',
    range: { min: 0, max: 80 },
    hint: 'px',
    help: '玻璃细边默认为 14px，其余边框默认为 0。模块自身的留白另行设置。',
  },
  {
    key: 'backdropBlur',
    label: '毛玻璃模糊',
    kind: 'num',
    placeholder: '0',
    range: { min: 0, max: 40 },
    hint: 'px，0=关',
    help: '模糊卡片背后的大屏内容。配合半透明背景可形成磨砂效果。',
  },
  { key: 'corners', label: '四角辉光', kind: 'bool', defaultOn: true },
  { key: 'showTitle', label: '显示标题', kind: 'bool', defaultOn: true },
]

// 可选描边边数选项列表
const BORDER_SIDE_OPTIONS: readonly DtSelectOption[] = [
  { value: '', label: '四边（默认）' },
  { value: 'top', label: '仅上边' },
  { value: 'bottom', label: '仅下边' },
  { value: 'left', label: '仅左边' },
  { value: 'right', label: '仅右边' },
]

// 边框描边与呼吸效果字段
const BORDER_FIELDS: readonly CardField[] = [
  {
    key: 'borderStyle',
    label: '边框样式',
    kind: 'enum',
    options: BORDER_STYLE_OPTIONS,
  },
  { key: 'border', label: '边框色', kind: 'color' },
  {
    key: 'borderHover',
    label: '悬停边框色',
    kind: 'color',
    help: '鼠标悬停时的颜色。启用呼吸描边后，该颜色也用于描边亮度最高的时刻。',
  },
  {
    key: 'cornerColor',
    label: '角标色',
    kind: 'color',
    help: '同时影响角标与辉光、双线等边框的强调色。',
  },
  {
    key: 'borderPulse',
    label: '呼吸描边',
    kind: 'bool',
    help: '为边框叠加明暗交替的动画，适用于辉光、虚线和角括号等样式。「呼吸描边」样式已包含此效果。',
  },
  {
    key: 'borderPulseDuration',
    label: '呼吸周期',
    kind: 'num',
    placeholder: '6',
    range: { min: 0.5, max: 60, step: 0.5 },
    hint: '秒',
    help: '一次由暗变亮再变暗的时长。选择呼吸描边样式或打开呼吸描边开关后生效。',
  },
  {
    key: 'borderSide',
    label: '描边边数',
    kind: 'enum',
    options: BORDER_SIDE_OPTIONS,
  },
]

// 四角角标形状与几何字段
const CORNER_FIELDS: readonly CardField[] = [
  {
    key: 'cornerStyle',
    label: '角标形状',
    kind: 'enum',
    options: [
      { value: '', label: '方形辉光（默认）' },
      { value: 'bracket', label: 'L 形角括号' },
      { value: 'dot', label: '小方点' },
    ],
  },
  {
    key: 'cornerSize',
    label: '角标尺寸',
    kind: 'num',
    placeholder: '10',
    range: { min: 0, max: 60 },
    hint: 'px',
    help: '角标尺寸同时决定角括号的长度和切角的大小，使边框与角标对齐。',
  },
  {
    key: 'cornerGlow',
    label: '角标辉光',
    kind: 'num',
    placeholder: '5',
    range: { min: 0, max: 40 },
    hint: 'px',
    help: '「角括号」和「切角边框」不使用此设置。为这两种样式添加辉光时，光效沿整个卡片轮廓显示。',
  },
  {
    key: 'cornerOpacity',
    label: '角标透明度',
    kind: 'num',
    placeholder: '0.9',
    range: { min: 0, max: 1, step: 0.1, precision: 2 },
    hint: '0–1',
  },
  {
    key: 'cornerOffset',
    label: '角标内缩',
    kind: 'num',
    placeholder: '0',
    range: { min: 0, max: 40 },
    hint: 'px，贴框内沿',
  },
]

// 标题栏样式与装饰带字段
const TITLE_FIELDS: readonly CardField[] = [
  { key: 'titleColor', label: '标题色', kind: 'color' },
  {
    key: 'titleAlign',
    label: '纵向对齐',
    kind: 'enum',
    options: [
      { value: '', label: '居中（默认）' },
      { value: 'bottom', label: '底对齐' },
    ],
  },
  { key: 'titlePadding', label: '标题内边距', kind: 'pad3' },
  {
    key: 'titleGap',
    label: '竖条与文字间距',
    kind: 'num',
    placeholder: '8',
    range: { min: 1, max: 40 },
    hint: 'px',
  },
  {
    key: 'titleFontSize',
    label: '标题字号',
    kind: 'num',
    placeholder: '13',
    range: { min: 8, max: 48 },
    hint: 'px',
  },
  {
    key: 'titleFontWeight',
    label: '标题字重',
    kind: 'enum',
    options: [
      { value: '', label: '半粗 600（默认）' },
      { value: '400', label: '常规 400' },
      { value: '500', label: '中黑 500' },
      { value: '600', label: '半粗 600' },
      { value: '700', label: '粗体 700' },
    ],
  },
  {
    key: 'titleLetterSpacing',
    label: '标题字距',
    kind: 'num',
    placeholder: '默认',
    range: { min: 0, max: 20, step: 0.5 },
    hint: 'px，留空 0.025em',
  },
  {
    key: 'titleBarWidth',
    label: '竖条宽度',
    kind: 'num',
    placeholder: '3',
    range: { min: 0, max: 20 },
    hint: 'px',
  },
  {
    key: 'titleBarFull',
    label: '竖条贯穿整行',
    kind: 'bool',
    hint: '竖条高度拉满标题行',
  },
  {
    key: 'titleBarRadius',
    label: '竖条圆角',
    kind: 'num',
    placeholder: '胶囊',
    range: { min: 0, max: 20 },
    hint: 'px，0=方角',
  },
  {
    key: 'titleBarGlow',
    label: '竖条辉光',
    kind: 'num',
    placeholder: '6',
    range: { min: 0, max: 40 },
    hint: 'px',
  },
  { key: 'titleBarColor', label: '竖条颜色', kind: 'color' },
  {
    key: 'titleBarColorAlt',
    label: '竖条脉动辅色',
    kind: 'color',
    help: '启用标题脉动后，竖条颜色将在主色和辅色之间渐变。',
  },
  {
    key: 'titlePulse',
    label: '标题脉动',
    kind: 'bool',
    hint: '竖条主辅色互换 + 文字辉光呼吸',
  },
  {
    key: 'titlePulseDuration',
    label: '脉动周期',
    kind: 'num',
    placeholder: '3',
    range: { min: 0.5, max: 60, step: 0.5 },
    hint: '秒',
  },
  {
    key: 'titleRule',
    label: '右侧装饰带',
    kind: 'enum',
    options: [
      { value: '', label: '跟随上级' },
      { value: 'none', label: '无装饰带' },
      { value: 'line', label: '细线' },
      { value: 'hatch', label: '45° 斜纹' },
      { value: 'ribbon', label: '切角横幅' },
    ],
  },
  {
    key: 'titleRuleHeight',
    label: '装饰带高度',
    kind: 'num',
    placeholder: '13',
    range: { min: 0, max: 40 },
    hint: 'px',
  },
  {
    key: 'titleRuleOpacity',
    label: '装饰带透明度',
    kind: 'num',
    placeholder: '0.3',
    range: { min: 0, max: 1, step: 0.1, precision: 2 },
    hint: '0–1',
  },
]

// 正文排版默认字段
const TEXT_FIELDS: readonly CardField[] = [
  {
    key: 'fontFamily',
    label: '正文字体',
    kind: 'enum',
    options: [
      { value: '', label: '跟随主题（默认）' },
      { value: 'sans', label: '无衬线' },
      { value: 'display', label: '标题体' },
      { value: 'mono', label: '等宽' },
    ],
  },
  {
    key: 'digitFont',
    label: '读数字体',
    kind: 'enum',
    options: [
      { value: '', label: '继承上级' },
      ...DASHBOARD_DIGIT_FONT_OPTIONS.map((option) => ({
        value: option.value,
        label: option.label,
      })),
    ],
    help: '只影响模块内标记为读数的数字；日期、标识和说明文字保持默认字体。',
  },
  {
    key: 'fontSize',
    label: '正文字号',
    kind: 'num',
    placeholder: '跟随主题',
    range: { min: 8, max: 72 },
    hint: 'px',
  },
  {
    key: 'textColor',
    label: '正文字色',
    kind: 'color',
    help: '用于未单独设置颜色的模块。文本块等模块的独立颜色设置优先。',
  },
]

// 卡片交互效果字段
const FX_FIELDS: readonly CardField[] = [
  {
    key: 'hoverLift',
    label: '悬停上浮',
    kind: 'num',
    placeholder: '0',
    range: { min: 0, max: 40 },
    hint: 'px',
  },
  {
    key: 'hoverGlow',
    label: '悬停辉光',
    kind: 'bool',
    hint: '悬停时叠加内外双层辉光',
  },
]

/** 外观字段分组定义。 */
export interface CardFieldGroup {
  id: string
  label: string
  fields: readonly CardField[]
}

export const CARD_COMMON_FIELDS = COMMON_FIELDS // 常显的卡片表面与显示开关

// 外观字段的可折叠分组
export const CARD_FIELD_GROUPS: readonly CardFieldGroup[] = [
  { id: 'border', label: '边框', fields: BORDER_FIELDS },
  { id: 'corner', label: '四角', fields: CORNER_FIELDS },
  { id: 'title', label: '标题条', fields: TITLE_FIELDS },
  { id: 'text', label: '文字', fields: TEXT_FIELDS },
  { id: 'fx', label: '交互', fields: FX_FIELDS },
]

export const DEFAULT_OPEN_GROUP = 'border' // 默认展开的外观字段分组

/** 模块级外观面板的适配上下文。 */
export interface CardFieldContext {
  /** 选中模块的壳形态。 */
  chrome: ModuleChrome
  /** 清单声明不支持的外观键集合。 */
  unsupportedKeys: ReadonlySet<string>
  /** 合成后的有效外观配置。 */
  effective: CardChrome
}

// 裸渲染壳不支持的框类外观键
export const BARE_HIDDEN_KEYS: ReadonlySet<string> = new Set([
  'bg',
  'contentPadding',
  'backdropBlur',
  'hoverLift',
  'hoverGlow',
])

// 无边框样式下不生效的描边子项键
const BORDER_DETAIL_KEYS: ReadonlySet<keyof CardChrome> = new Set([
  'border',
  'borderHover',
  'cornerColor',
  'borderPulse',
  'borderPulseDuration',
  'borderSide',
])

/**
 * 过滤出当前模块外观面板中可见的字段。
 * @param fields 待过滤的字段列表
 * @param context 模块级适配上下文
 * @param effectiveBorderStyle 当前生效的边框样式
 */
export function visibleCardFields(
  fields: readonly CardField[],
  context: CardFieldContext | undefined,
  effectiveBorderStyle?: CardChrome['borderStyle'],
): readonly CardField[] {
  const borderStyle = effectiveBorderStyle ?? context?.effective.borderStyle
  const hideBorderDetails = borderStyle === 'none'
  if (context === undefined && !hideBorderDetails) return fields
  return fields.filter((field) => {
    if (hideBorderDetails && BORDER_DETAIL_KEYS.has(field.key)) return false
    if (context === undefined) return true
    if (context.unsupportedKeys.has(field.key)) return false
    if (
      context.effective.borderStyle === 'glass' &&
      (field.key === 'bg' || field.key === 'backdropBlur')
    )
      return true
    return !(context.chrome === 'bare' && BARE_HIDDEN_KEYS.has(field.key))
  })
}

/**
 * 判断当前边框样式是否直接使用角标相关设置。
 * @param effective 当前有效外观配置
 */
function isCornerFedByBorder(effective: CardChrome): boolean {
  const border = effective.borderStyle
  if (border == null || border === '') return false
  const style = normalizeCardBorderStyle(border)
  return style === 'bracket' || style === 'cut'
}

/**
 * 返回指定字段分组当前被禁用的原因说明，可用时返回 null。
 * @param groupId 外观字段分组标识
 * @param context 模块级适配上下文
 */
export function cardGroupDisabledReason(
  groupId: string,
  context: CardFieldContext,
): string | null {
  const effective = context.effective
  if (groupId === 'corner') {
    if (
      context.chrome === 'bare' &&
      bareBorderClasses(effective).length === 0
    ) {
      return '需先选择边框样式：裸渲染模块配了边框样式才画四角'
    }
    if (
      effective.corners === false &&
      !context.unsupportedKeys.has('corners') &&
      !isCornerFedByBorder(effective)
    ) {
      return '已被「四角辉光」开关关闭'
    }
  }
  if (
    groupId === 'title' &&
    effective.showTitle === false &&
    !context.unsupportedKeys.has('showTitle')
  ) {
    return '已被「显示标题」开关关闭'
  }
  return null
}

export const TITLE_PAD_DEFAULT: readonly number[] = [8, 12, 6] // 标题内边距默认值

export const TITLE_PAD_LABELS: readonly string[] = ['上', '左右', '下'] // 标题内边距各分量标签

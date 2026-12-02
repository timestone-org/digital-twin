/** @fileoverview 页头的创建缺省、轮廓预设与按风格分组的配置。 */
import type { ConfigField } from '@dt/contracts'

import { defineModule } from '../../registry'
import {
  CONTAINER_CONFIG_KEY,
  CONTAINER_PAD_DEFAULT_PX,
} from '../../shared/container'
import {
  PODIUM_BACKGROUND,
  HEADER_DECOS,
  HEADER_VARIANTS,
  MODERN_HEADER_VALUES,
  isModernHeaderVariant,
} from './options'

/** 使用传统纹理、扫描线与标题装饰的轮廓。 */
const DECORATED_VARIANTS = HEADER_VARIANTS.filter(
  (item) => item.value !== 'plain' && !isModernHeaderVariant(item.value),
).map((item) => item.value)

/** 画底部辉光线的那几档。「翼台」的下沿归轮廓收口，不画线。 */
const GLOW_LINE_VARIANTS = DECORATED_VARIANTS.filter(
  (value) => value !== 'podium',
)

/** 有装饰条的那几档；「无」档下中缝没有意义。 */
const DECORATED_STYLES = HEADER_DECOS.filter(
  (item) => item.value !== 'none',
).map((item) => item.value)

/** 扫光的四个从属项，只在扫光开着时露出来。 */
const SCAN_FIELDS: ConfigField[] = [
  {
    key: 'scanWidth',
    label: '扫光宽度 (%)',
    type: 'number',
    group: '经典动效',
    default: 30,
    min: 1,
    max: 100,
    step: 1,
    span: 'half',
    help: '光带宽度占页头宽度的比例；偏离 30% 较多时，循环边界可能出现跳变。',
    when: { key: 'scan', in: [true] },
  },
  {
    key: 'scanDuration',
    label: '扫光周期 (s)',
    type: 'number',
    group: '经典动效',
    default: 4,
    min: 0.5,
    max: 60,
    step: 0.5,
    span: 'half',
    help: '光带完成一次横向运动的时长，循环播放。',
    when: { key: 'scan', in: [true] },
  },
  {
    // 默认给变量而不是字面色值，换主题时扫光跟着卡片描边色一起变
    key: 'scanColor',
    label: '扫光颜色',
    type: 'color',
    group: '经典动效',
    default: 'var(--card-border)',
    span: 'half',
    help: '光带中心色，两端自动淡出为透明。',
    when: { key: 'scan', in: [true] },
  },
  {
    key: 'scanAbove',
    label: '扫光置顶',
    type: 'boolean',
    group: '经典动效',
    default: true,
    span: 'half',
    help: '开启后光带位于花纹与扫描线上方；子节点始终位于光带上方。',
    when: { key: 'scan', in: [true] },
  },
]

export default defineModule({
  type: 'header',
  description:
    '固定在大屏顶部的单实例整宽容器，标题、导航、时钟和品牌标识由独立子节点承载。悬浮中庭、侧章叠页和弧光天际使用可调的双色表面。经典轮廓可配置装饰和扫光。子节点坐标相对内部内容区计算，调整内部留白会移动其原点。',
  displayName: '页头',
  category: '布局',
  icon: 'layout-grid',
  keywords: ['header', 'yetou', '页头', '顶部', '标题栏'],
  chrome: 'bare',
  isContainer: true,
  region: 'header',
  contentKeys: [CONTAINER_CONFIG_KEY],
  // 壳里没有标题条，整套标题键都没有消费点。少登记一个 = 面板上多一个
  // 「配了没反应」的控件
  unsupportedChromeKeys: [
    'showTitle',
    'titleColor',
    'titleAlign',
    'titlePadding',
    'titleGap',
    'titleFontSize',
    'titleFontWeight',
    'titleLetterSpacing',
    'titleBarWidth',
    'titleBarFull',
    'titleBarRadius',
    'titleBarGlow',
    'titleBarColor',
    'titleBarColorAlt',
    'titlePulse',
    'titlePulseDuration',
    'titleRule',
    'titleRuleHeight',
    'titleRuleOpacity',
  ],
  defaultSize: { width: 1920, height: 108, minWidth: 240, minHeight: 48 },
  // 新节点采用独立轮廓，旧文档仍从下方字段的 default 读取经典斜纹。
  defaultConfig: {
    variant: 'terrace',
    __cardStyle: { corners: false, borderStyle: 'none' },
  },
  showPresetThumbnails: true,
  configPresets: [
    {
      id: 'terrace',
      label: '悬浮中庭',
      hint: '中央标题台搭配左右分舱，适合标题居中、两侧放站点与时钟的页头。',
      config: { variant: 'terrace' },
    },
    {
      id: 'folio',
      label: '侧章叠页',
      hint: '左侧层叠的色面承托标题，右侧留给时钟或运行状态。',
      config: { variant: 'folio' },
    },
    {
      id: 'horizon',
      label: '弧光天际',
      hint: '低位弧带衬托中间标题，适合横向展开的监控总览。',
      config: { variant: 'horizon' },
    },
    {
      id: 'podium',
      label: '翼台横幅',
      hint: '套用内置翼台底图与 4 秒横向扫光，将替换当前背景底图。',
      config: {
        variant: 'podium',
        bgImage: PODIUM_BACKGROUND,
        // 两侧不放装饰条：标题、地点与时钟都是子节点，装饰条会与它们抢位置
        deco: 'none',
        // CRT 扫描线走大屏级的全屏一层，页头这层再来一遍会明显更脏
        scanlines: false,
        scan: true,
        scanWidth: 30,
        scanDuration: 4,
        scanColor: 'var(--card-border)',
        scanAbove: true,
      },
    },
  ],
  configSchema: [
    {
      key: 'variant',
      label: '页头轮廓',
      type: 'enum',
      group: '轮廓与配色',
      default: 'default',
      span: 'full',
      help: '决定标题背后的形状。标题、导航和时钟均可在图层里单独选中，调整位置与字号。',
      options: [...HEADER_VARIANTS],
    },
    {
      key: 'accent',
      label: '主色',
      type: 'color',
      group: '轮廓与配色',
      default: 'var(--accent-primary)',
      span: 'half',
      help: '用于轮廓的主色面；在经典风格中控制花纹、装饰条和底线的颜色。',
    },
    {
      key: 'secondaryAccent',
      label: '辅色',
      type: 'color',
      group: '轮廓与配色',
      default: 'var(--accent-secondary)',
      span: 'half',
      when: { key: 'variant', in: MODERN_HEADER_VALUES },
      help: '与主色搭配形成层次。留空时跟随主题辅色。',
    },
    {
      key: 'surfaceStrength',
      label: '表面浓度 (%)',
      type: 'range',
      group: '轮廓与配色',
      default: 70,
      min: 0,
      max: 100,
      step: 1,
      span: 'full',
      when: { key: 'variant', in: MODERN_HEADER_VALUES },
      help: '调低可透出更多底图或画布，调高可突出页头轮廓。子节点保持原有透明度。',
    },
    {
      key: 'background',
      label: '背景色',
      type: 'color',
      group: '背景素材',
      default: '',
      span: 'half',
      placeholder: '跟随大屏背景',
      help: '填充轮廓和底图下方的底色。留空可透出大屏背景。',
    },
    {
      // 底图单独一层：滤镜只染底图，不把子节点的文字一起偏色
      key: 'bgImage',
      label: '背景底图',
      type: 'image',
      group: '背景素材',
      default: '',
      span: 'full',
      placeholder: '留空时使用风格内置花纹',
      help: '可使用素材、图片地址或 CSS background。图片按整宽贴底显示。切换到新轮廓时会收起经典翼台内置底图，自选底图继续显示。',
    },
    {
      key: 'bgFilter',
      label: '底图滤镜（CSS）',
      type: 'string',
      group: '背景素材',
      default: '',
      span: 'full',
      placeholder: '留空时使用主题装饰滤镜',
      help: '调整自定义底图或翼台内置轮廓，例如 brightness(0.8) 可压暗底图。标题等子节点保留原色。',
    },
    {
      key: 'deco',
      label: '两侧装饰',
      type: 'enum',
      group: '经典装饰',
      default: 'bars',
      span: 'half',
      help: '沿中线左右对称的一对装饰；选「无」即不添加。',
      // ⚠ 「素净」把花纹层整个关掉，装饰条在它下面根本不画（Component.vue 的
      //   `isDecorated`）。不声明这个条件的话，面板上摆着一个选了没反应的下拉
      when: { key: 'variant', in: DECORATED_VARIANTS },
      options: [...HEADER_DECOS],
    },
    {
      key: 'decoGap',
      label: '装饰中缝 (px)',
      type: 'number',
      group: '经典装饰',
      default: 0,
      min: 0,
      max: 800,
      step: 10,
      span: 'half',
      help: '两侧装饰的中央间距；0 表示按宽度自适应，中央子节点较宽时可适当增大。',
      when: { key: 'deco', in: DECORATED_STYLES },
    },
    {
      key: 'glowLineInset',
      label: '底线内缩 (%)',
      type: 'number',
      group: '经典装饰',
      default: 0,
      min: 0,
      max: 49,
      step: 1,
      span: 'half',
      help: '0 表示铺满整行，10 表示两端各留出 10% 的宽度。',
      when: { key: 'variant', in: GLOW_LINE_VARIANTS },
    },
    {
      key: 'glowLineGlow',
      label: '底线外发光',
      type: 'boolean',
      group: '经典装饰',
      default: true,
      span: 'half',
      help: '关闭后仅显示 1px 渐变线，不显示外发光。',
      when: { key: 'variant', in: GLOW_LINE_VARIANTS },
    },
    {
      key: 'scanlines',
      label: 'CRT 扫描线',
      type: 'boolean',
      group: '经典动效',
      default: true,
      span: 'half',
      help: '页头表面的横向扫描线纹理。',
      // 「素净」风格把花纹层整个关掉，这个开关在它下面调了没有任何变化 → 面板同步隐藏
      when: { key: 'variant', in: DECORATED_VARIANTS },
    },
    {
      // 默认关闭：会动的光带是显式选项，不默认加在页头上
      key: 'scan',
      label: '横向扫光',
      type: 'boolean',
      group: '经典动效',
      default: false,
      span: 'half',
      help: '一条自左向右循环掠过页头的渐变光带。',
      when: { key: 'variant', in: DECORATED_VARIANTS },
    },
    ...SCAN_FIELDS,
    {
      key: CONTAINER_CONFIG_KEY,
      label: '子节点留白',
      type: 'object',
      span: 'full',
      group: '内容布局',
      // ⚠ 整块缺省写在这里，不从子字段拼：两个形状一定会漂（shared/config.ts）
      default: { pad: CONTAINER_PAD_DEFAULT_PX },
      help: '按设计像素向内缩进标题、时钟等子节点的布局区域。只换外观时可沿用原值。',
      fields: [
        {
          key: 'pad',
          label: '四周内边距 (px)',
          type: 'number',
          default: CONTAINER_PAD_DEFAULT_PX,
          min: 0,
          max: 64,
          step: 1,
        },
      ],
    },
  ],
  // 页头自己不取数：标题、时钟、读数都是子节点，各自绑各自的
  bindings: [],
  // 刻意不给 preview：页头自带花纹与底线，空着也看得见，编一份演示配置只会让画布与
  // 运行态长得不一样
  component: () => import('./Component.vue'),
})

/**
 * @fileoverview 验证 info-feed 各配置预设的渲染表现及基准观感取值。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import Component from '../../../src/modules/info-feed/Component.vue'
import { FEED_SLOT_KEY } from '../../../src/modules/info-feed/feed'
import manifest from '../../../src/modules/info-feed/manifest'
import { INFO_FEED_PRESETS } from '../../../src/modules/info-feed/presets'
import { configDefaults } from '../../../src/shared/config'

const DEFAULTS = configDefaults(manifest.configSchema) // 清单缺省配置

// 基准观感默认值
const SOURCE_DEFAULTS = {
  dotSize: 8,
  dotGlow: 6,
  textSize: 13,
  secondarySize: 12,
  rowBorderStyle: 'dotted',
  sortByRank: false,
  scrollSpeed: 3,
}

// 基准行内边距取值
const SOURCE_ROW_PADDING = { y: 7, x: 4 }

// 基准行分隔线选项顺序
const SOURCE_BORDER_ORDER = ['dotted', 'dashed', 'solid', 'none']

// 气象预警测试消息列表
const WEATHER = [
  { level: 'blue', text: '蓝色', time: '08:00' },
  { level: 'red', text: '红色', time: '10:24' },
  { level: 'green', text: '解除', time: '11:00' },
  { level: 'orange', text: '橙色', time: '09:40' },
  { level: 'yellow', text: '黄色', time: '09:10' },
]

/**
 * 按预设标识查找并返回其配置对象。
 * @param id 预设标识
 */
function preset(id: string): Record<string, unknown> {
  const found = INFO_FEED_PRESETS.find((item) => item.id === id)
  if (found === undefined) throw new Error(`没有这一套预设：${id}`)
  return found.config
}

/**
 * 按指定预设挂载信息流组件。
 * @param id 预设标识
 * @param items 输入的消息条目列表
 */
function render(id: string, items: unknown = WEATHER) {
  return mount(Component, {
    props: {
      config: { ...DEFAULTS, ...preset(id) },
      values: { [FEED_SLOT_KEY]: items },
    },
  })
}

/**
 * 获取指定预设渲染后目标行的内联样式字符串。
 * @param id 预设标识
 * @param index 目标行下标
 */
function styleOfRow(id: string, index: number): string {
  return render(id).findAll('.if-row')[index]?.attributes('style') ?? ''
}

/** 验证普通消息流预设的渲染结果。 */
describe('消息流那一套', () => {
  /** 验证行内圆点、级别、正文、时刻及右侧时刻布局。 */
  it('圆点、级别、正文、时刻四件都在，时刻排在正文之后', () => {
    const wrapper = render('feed-plain')
    const row = wrapper.get('.if-row')

    expect(row.classes()).toContain('if--border-dotted')
    expect(row.classes()).toContain('if--time-right')
    expect(row.find('.if-dot').exists()).toBe(true)
    expect(wrapper.findAll('.if-dot')).toHaveLength(5)
    expect(wrapper.findAll('.if-time')).toHaveLength(5)
    expect(wrapper.findAll('.if-level')).toHaveLength(4)
  })

  /** 验证内置档位仅展示可识别的四档级别文字。 */
  it('走内置档：橙认不出，级别文字只出得来四档', () => {
    const wrapper = render('feed-plain')

    expect(wrapper.findAll('.if-level').map((node) => node.text())).toEqual([
      '提示',
      '危险',
      '正常',
      '警告',
    ])
  })

  /** 验证未开启重排时保持消息推送顺序。 */
  it('不重排：屏上的次序就是推送次序', () => {
    const wrapper = render('feed-plain')

    expect(wrapper.findAll('.if-text').map((node) => node.text())).toEqual([
      '蓝色',
      '红色',
      '解除',
      '橙色',
      '黄色',
    ])
  })
})

/** 验证气象预警预设的渲染结果。 */
describe('气象预警那一套', () => {
  /** 验证五档预警均渲染对应级别文案。 */
  it('五档各有官方说法的级别文字，橙也认得出来', () => {
    const wrapper = render('weather-alert')

    expect(wrapper.findAll('.if-level').map((node) => node.text())).toEqual([
      '红色预警',
      '橙色预警',
      '黄色预警',
      '蓝色预警',
      '预警解除',
    ])
  })

  /** 验证按严重度重排后按红橙黄蓝解除展示。 */
  it('按级别重排：红橙黄蓝解除，与推送次序无关', () => {
    const wrapper = render('weather-alert')

    expect(wrapper.findAll('.if-text').map((node) => node.text())).toEqual([
      '红色',
      '橙色',
      '黄色',
      '蓝色',
      '解除',
    ])
  })

  /** 验证五档预警颜色均正确注入到对应行样式。 */
  it('五档的颜色逐行注入，橙是那一档调出来的中间色', () => {
    expect(styleOfRow('weather-alert', 0)).toContain('var(--state-danger)')
    expect(styleOfRow('weather-alert', 1)).toContain('color-mix(')
    expect(styleOfRow('weather-alert', 2)).toContain('var(--state-warning)')
    expect(styleOfRow('weather-alert', 3)).toContain('var(--state-info)')
    expect(styleOfRow('weather-alert', 4)).toContain('var(--state-success)')
  })
})

/** 验证预设关键尺寸与行为取值符合基准设定。 */
describe('关键取值逐条对回参考源码', () => {
  /** 验证圆点直径与辉光使用基准默认值。 */
  it('圆点直径与辉光就是源码那两个缺省', () => {
    const sizes = INFO_FEED_PRESETS.map((item) => [
      item.config.dotSize,
      item.config.dotGlow,
    ])

    expect(sizes).toEqual(
      INFO_FEED_PRESETS.map(() => [
        SOURCE_DEFAULTS.dotSize,
        SOURCE_DEFAULTS.dotGlow,
      ]),
    )
  })

  /** 验证正文、级别和时刻字号符合基准设定。 */
  it('正文字号就是源码那一档，级别与时刻共用源码的次要字号', () => {
    const sizes = INFO_FEED_PRESETS.map((item) => [
      item.config.textSize,
      item.config.levelSize,
      item.config.timeSize,
    ])

    expect(sizes).toEqual(
      INFO_FEED_PRESETS.map(() => [
        SOURCE_DEFAULTS.textSize,
        SOURCE_DEFAULTS.secondarySize,
        SOURCE_DEFAULTS.secondarySize,
      ]),
    )
  })

  /** 验证行内边距与基准取值一致。 */
  it('行内边距对回源码那句写死的 padding', () => {
    const pads = INFO_FEED_PRESETS.map((item) => [
      item.config.rowPadY,
      item.config.rowPadX,
    ])

    expect(pads).toEqual(
      INFO_FEED_PRESETS.map(() => [SOURCE_ROW_PADDING.y, SOURCE_ROW_PADDING.x]),
    )
  })

  /** 验证分隔线默认值及选项顺序符合基准设定。 */
  it('分隔线取源码的缺省档，四档档序也与源码逐字相同', () => {
    const styles = INFO_FEED_PRESETS.map((item) => item.config.rowBorderStyle)
    const options = manifest.configSchema
      .find((field) => field.key === 'rowBorderStyle')
      ?.options?.map((option) => option.value)

    expect(styles).toEqual(
      INFO_FEED_PRESETS.map(() => SOURCE_DEFAULTS.rowBorderStyle),
    )
    expect(options).toEqual(SOURCE_BORDER_ORDER)
  })

  /** 验证滚动速度及各预设重排开关设置。 */
  it('滚动秒数取公共字段的缺省，只有气象那一套把重排打开', () => {
    const scroll = INFO_FEED_PRESETS.map((item) => [
      item.config.scrollSpeed,
      item.config.sortByRank,
    ])

    expect(scroll[0]).toEqual([
      SOURCE_DEFAULTS.scrollSpeed,
      SOURCE_DEFAULTS.sortByRank,
    ])
    expect(scroll[1]).toEqual([SOURCE_DEFAULTS.scrollSpeed, true])
  })
})

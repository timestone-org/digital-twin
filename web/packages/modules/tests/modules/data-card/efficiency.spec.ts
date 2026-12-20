/**
 * @fileoverview 验证能效场景中仪表卡与三张数据卡夹具的配置合法性与渲染契约。
 */
import type { ConfigField } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __resetCardParts } from '../../../src/cardParts/registry'
import DataCard from '../../../src/modules/data-card/Component.vue'
import cardManifest from '../../../src/modules/data-card/manifest'
import { registerBuiltinCardParts } from '../../../src/modules/data-card/parts'
import GaugeCard from '../../../src/modules/gauge-card/Component.vue'
import gaugeManifest from '../../../src/modules/gauge-card/manifest'
import FIXTURE from './efficiency.fixture.json'

/** 通用配置或数据行字典。 */
type Bag = Record<string, unknown>

const GAUGE = FIXTURE.gauge as Bag // 仪表卡测试夹具配置
const CARD = FIXTURE.card as Bag // 数据卡测试夹具配置

/**
 * 摊平配置清单中所有顶层、分组及数组行字段键名。
 * @param schema 配置字段清单
 */
function keysOf(schema: readonly ConfigField[]): Set<string> {
  const out = new Set<string>()
  for (const field of schema) {
    out.add(field.key)
    for (const child of field.fields ?? []) out.add(child.key)
    for (const row of field.itemSchema ?? []) out.add(row.key)
  }
  return out
}

const GAUGE_KEYS = keysOf(gaugeManifest.configSchema) // 仪表清单合法键集合
const CARD_KEYS = keysOf(cardManifest.configSchema) // 数据卡清单合法键集合

beforeEach(registerBuiltinCardParts)
afterEach(__resetCardParts)

/** 夹具配置键合法性检查测试。 */
describe('两份配置都落在清单里', () => {
  /** 验证仪表夹具的所有配置键均已声明。 */
  it('仪表那份的键都在清单里', () => {
    expect(Object.keys(GAUGE).filter((key) => !GAUGE_KEYS.has(key))).toEqual([])
  })

  /** 验证数据卡夹具的顶层、格与部件键均已声明。 */
  it('卡片那份的键都在清单里，格与部件两层也算', () => {
    const rows = [...(CARD.cells as Bag[]), ...(CARD.parts as Bag[])].flatMap(
      (row) => Object.keys(row),
    )

    expect(
      [...new Set([...Object.keys(CARD), ...rows])].filter(
        (key) => !CARD_KEYS.has(key),
      ),
    ).toEqual([])
  })
})

/** 仪表卡满弧、指针与光谱色标渲染测试。 */
describe('仪表画成了满弧 + 指针 + 光谱', () => {
  /**
   * 按指定读数挂载能效仪表卡。
   * @param value 仪表当前读数
   */
  function gauge(value: unknown = 1.2) {
    return mount(GaugeCard, {
      props: {
        config: GAUGE,
        values: { gaugeValues: [{ value }] },
        meta: { slots: { 'gaugeValues[0].value': { state: 'ok' } } },
      },
    })
  }

  /** 验证仪表渲染完整圆弧。 */
  it('整条弧上色而不是按读数裁', () => {
    expect(gauge().get('.gc-arc__fill').classes()).toContain(
      'gc-arc__fill--full',
    )
  })

  /** 验证仪表渲染指针元素。 */
  it('画出指针', () => {
    expect(gauge().find('.gc-needle__blade').exists()).toBe(true)
  })

  /** 验证四档渐变色标顺序与颜色正确。 */
  it('四档色标都摆上了，红在左青在右', () => {
    const stops = gauge().findAll('stop')

    expect(stops).toHaveLength(4)
    expect(stops[0]?.attributes('stop-color')).toBe('var(--state-danger)')
    expect(stops[3]?.attributes('stop-color')).toBe('var(--accent-secondary)')
  })

  /** 验证量程内的读数与说明文字正常展示。 */
  it('量程是 COP 的 0–4，读数与说明都在', () => {
    const wrapper = gauge()

    expect(wrapper.text()).toContain('1.2')
    expect(wrapper.text()).toContain('系统热能 COP')
  })
})

/** 能效三张数据卡渲染测试。 */
describe('三张卡摆成了图上那个样子', () => {
  /**
   * 按指定数据行挂载能效数据卡并等待异步部件就绪。
   * @param rows 逐格数据行
   */
  async function cards(rows: readonly Bag[]) {
    const wrapper = mount(DataCard, {
      props: { config: CARD, values: { cellValues: [...rows] } },
    })
    await vi.dynamicImportSettled()
    await flushPromises()
    return wrapper
  }

  const ROWS = [
    { value: 2578, ratio: 37.5 },
    { value: 1273, ratio: 18.5 },
    { value: 3020, ratio: 44 },
  ]

  /** 验证渲染三张卡片且每张包含圆点名称。 */
  it('三张卡，每张一个圆点名称', async () => {
    const wrapper = await cards(ROWS)

    expect(wrapper.findAll('.dc-cell')).toHaveLength(3)
    expect(wrapper.findAll('.dc-label__dot')).toHaveLength(3)
  })

  /** 验证每张卡片独立应用格基色变量。 */
  it('逐张换基色，圆点与左色条跟着走', async () => {
    const wrapper = await cards(ROWS)
    const styles = wrapper
      .findAll('.dc-cell')
      .map((one) => one.attributes('style') ?? '')

    expect(styles[0]).toContain('--dc-cell-color: var(--state-success)')
    expect(styles[1]).toContain('--dc-cell-color: var(--state-warning)')
    expect(styles[2]).toContain('--dc-cell-color: var(--state-danger)')
  })

  /** 验证数值按千分位与单位格式化。 */
  it('大读数带千分位与单位', async () => {
    const wrapper = await cards(ROWS)

    expect(wrapper.findAll('.dc-value__num')[0]?.text()).toBe('2,578')
    expect(wrapper.findAll('.dc-value__unit')[0]?.text()).toBe('kWh')
  })

  /** 验证每张卡片渲染右上角占比附加字段。 */
  it('右上角摆占比读数', async () => {
    const wrapper = await cards(ROWS)
    const extras = wrapper.findAll('.dc-extra')

    expect(extras).toHaveLength(3)
    expect(extras[0]?.text()).toContain('37.5')
    expect(extras[0]?.text()).toContain('%')
  })

  /** 验证分段格子条按占比点亮对应格数。 */
  it('分段格子按占比点亮：16 格里 37.5% 亮 6 格', async () => {
    const wrapper = await cards(ROWS)
    const rows = wrapper.findAll('.dc-cell')

    expect(rows[0]?.findAll('.dt-meter__block')).toHaveLength(16)
    expect(rows[0]?.findAll('.dt-meter__block--on')).toHaveLength(6)
    expect(rows[1]?.findAll('.dt-meter__block--on')).toHaveLength(3)
    expect(rows[2]?.findAll('.dt-meter__block--on')).toHaveLength(7)
  })

  /** 验证缺乏占比数据时隐藏分段格子条。 */
  it('没接占比时整条不画，也不画成零格', async () => {
    const wrapper = await cards([{ value: 2578 }])

    expect(wrapper.find('.dt-meter__block').exists()).toBe(false)
    expect(wrapper.find('.dc-value__num').text()).toBe('2,578')
  })
})

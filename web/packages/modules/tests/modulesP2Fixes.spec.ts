/**
 * @fileoverview 验证多个模块的边界行为：图标素材类别解析、空值单位抑制、
 * 进度条辉光回落与退化量程、仪表盘无效量程处理以及地图重复站点键去重。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { __resetCardParts } from '../src/cardParts/registry'
import DataCardComponent from '../src/modules/data-card/Component.vue'
import { registerBuiltinCardParts } from '../src/modules/data-card/parts'
import {
  TABLE_COLUMNS_KEY,
  TABLE_ROWS_KEY,
  buildTableView,
  cellFieldKey,
} from '../src/modules/data-table/cells'
import {
  GAUGE_ITEMS_KEY,
  buildGaugeViews,
  gaugeFieldKey,
} from '../src/modules/gauge-card/gauges'
import GeoMapComponent from '../src/modules/geo-map/Component.vue'
import {
  CARD_ITEMS_KEY,
  buildCardCells,
  cardFieldKey,
} from '../src/modules/info-card/cells'
import { readingOf } from '../src/modules/info-list/rowValue'
import MeterBar from '../src/shared/MeterBar.vue'
import {
  __resetAssetImages,
  configureAssetImages,
} from '../src/shared/assetImage'

beforeEach(registerBuiltinCardParts)

afterEach(() => {
  __resetCardParts()
  __resetAssetImages()
  vi.restoreAllMocks()
})

/** 验证数据卡片图标回落时使用的素材类别。 */
describe('data-card 图标回落素材种类', () => {
  /** 验证回落素材引用按 icon 类别请求解析。 */
  it('部件 fallback 为 asset 引用时按 icon 类别解析', async () => {
    const spy = vi.fn(
      (assetRef: string, kind: 'image' | 'icon') => `/oss/${kind}s/${assetRef}`,
    )
    configureAssetImages(spy)
    const wrapper = mount(DataCardComponent, {
      props: {
        config: {
          cells: [{ label: '电表' }],
          parts: [
            {
              kind: 'icon',
              'icon-fallback': 'asset:0192f0aa-0000-7000-8000-000000000001',
            },
          ],
        },
        values: { cellValues: [{ value: 12 }] },
      },
    })
    await vi.dynamicImportSettled()
    await flushPromises()
    expect(spy).toHaveBeenCalledWith(
      'asset:0192f0aa-0000-7000-8000-000000000001',
      'icon',
    )
    expect(wrapper.get('.dc-icon__img').attributes('src')).toBe(
      '/oss/icons/asset:0192f0aa-0000-7000-8000-000000000001',
    )
    wrapper.unmount()
  })
})

/** 验证多个模块在成功槽位值为空时隐藏单位。 */
describe('五个模块在 ok 槽空值时不显示单位', () => {
  /** 验证各模块对 null、NaN 与空白值显示占位符且不附带单位。 */
  it('info-card / info-list / data-table / gauge-card / geo-map 对 null 与 NaN 抑制单位', () => {
    const cards = buildCardCells({
      config: {
        [CARD_ITEMS_KEY]: [{ label: '电压', unit: 'kV', kind: 'number' }],
      },
      rows: [{ value: null }],
      slots: { [cardFieldKey(0, 'value')]: { state: 'ok', isStale: false } },
    })
    expect(cards[0]?.text).toBe('—')
    expect(cards[0]?.unit).toBe('')

    const listReading = readingOf({
      slot: { state: 'ok', isStale: false },
      raw: Number.NaN,
      hasSlots: true,
      precision: 1,
      grouping: false,
      unit: 'kW',
    })
    expect(listReading.text).toBe('—')
    expect(listReading.unit).toBe('')

    const table = buildTableView({
      config: {
        [TABLE_COLUMNS_KEY]: [{ key: 'c1', label: '功率', unit: 'kW' }],
        [TABLE_ROWS_KEY]: ['1号主机'],
      },
      rows: [{ c1: '   ' }],
      slots: { [cellFieldKey(0, 'c1')]: { state: 'ok', isStale: false } },
    })
    expect(table.rows[0]?.cells[0]?.text).toBe('—')

    const gauges = buildGaugeViews({
      config: {
        [GAUGE_ITEMS_KEY]: [{ label: '负载', unit: 'kW', min: 0, max: 100 }],
      },
      rows: [{ value: null }],
      slots: { [gaugeFieldKey(0, 'value')]: { state: 'ok', isStale: false } },
    })
    expect(gauges[0]?.text).toBe('—')
    expect(gauges[0]?.unit).toBe('')

    const mapWrapper = mount(GeoMapComponent, {
      props: {
        config: {
          markers: [{ label: 'A站', lng: 116.4, lat: 39.9, unit: 'kW' }],
        },
        values: { markerValues: [{ value: Number.NaN }] },
        meta: {
          slots: { 'markerValues[0].value': { state: 'ok', isStale: false } },
        },
      },
    })
    expect(mapWrapper.get('.geo-map__label-pill strong').text().trim()).toBe(
      '—',
    )
    mapWrapper.unmount()
  })
})

/** 验证进度条辉光默认值、退化量程与零值填充行为。 */
describe('MeterBar 辉光回落、退化量程与 0% 填充', () => {
  /** 验证未定义辉光变量时样式回落为 0px。 */
  it('未注入 --dt-meter-glow 时样式回落 0px，关闭辉光真实生效', () => {
    const source = readFileSync(
      join(process.cwd(), 'packages/modules/src/shared/MeterBar.vue'),
      'utf8',
    )
    expect(source).toContain('var(--dt-meter-glow, 0px)')
    expect(source).not.toContain('var(--dt-meter-glow, 6px)')
  })

  /** 验证量程倒挂或相等时隐藏目标标签与刻度，非 track 形态不渲染目标标签。 */
  it('量程倒挂或相等时隐藏目标标签与刻度，非 track 档不画目标标签', () => {
    const inverted = mount(MeterBar, {
      props: {
        meter: {
          show: true,
          label: '',
          text: '50%',
          fill: '50%',
          segments: null,
        },
        dot: false,
        kind: 'track',
        scale: {
          min: 100,
          max: 50,
          target: 75,
          targetLabel: '目标 ',
          wanFormat: false,
          wanDigits: 1,
          precision: 0,
          pillValue: null,
          pillUnit: '',
        },
      },
    })
    expect(inverted.find('.dt-meter__target').exists()).toBe(false)
    expect(inverted.find('.dt-meter__target-label').exists()).toBe(false)
    expect(inverted.findAll('.dt-meter__tick')).toHaveLength(0)
    inverted.unmount()

    const barKind = mount(MeterBar, {
      props: {
        meter: {
          show: true,
          label: '',
          text: '50%',
          fill: '50%',
          segments: null,
        },
        dot: false,
        kind: 'bar',
        scale: {
          min: 0,
          max: 100,
          target: 80,
          targetLabel: '目标 ',
          wanFormat: false,
          wanDigits: 1,
          precision: 0,
          pillValue: null,
          pillUnit: '',
        },
      },
    })
    expect(barKind.find('.dt-meter__target').exists()).toBe(false)
    expect(barKind.find('.dt-meter__target-label').exists()).toBe(false)
    barKind.unmount()
  })

  /** 验证百分比为零时不渲染进度条填充节点。 */
  it('data-card 进度条为 0% 时不渲染 2px 发光填充细条', async () => {
    const wrapper = mount(DataCardComponent, {
      props: {
        config: {
          cells: [{ label: '利用率' }],
          parts: [
            {
              kind: 'meter',
              'meter-source': 'ratio',
              'meter-slot': 'value',
              'meter-showPercent': true,
            },
          ],
        },
        values: { cellValues: [{ value: 0 }] },
      },
    })
    await vi.dynamicImportSettled()
    await flushPromises()
    expect(wrapper.find('.dt-meter__fill').exists()).toBe(false)
    expect(wrapper.get('.dt-meter__pct').text()).toBe('0%')
    wrapper.unmount()
  })
})

/** 验证仪表盘在无效量程下的显示与刻度行为。 */
describe('gauge-card 无效量程（min >= max）', () => {
  /** 验证无效量程不输出百分号占位符或无效刻度。 */
  it('不输出带百分号的占位符，也不生成倒序或重复刻度', () => {
    const percentMode = buildGaugeViews({
      config: {
        readout: 'percent',
        scale: { ticks: true, tickCount: 4 },
        [GAUGE_ITEMS_KEY]: [{ label: '压力', min: 100, max: 100 }],
      },
      rows: [{ value: 50 }],
      slots: undefined,
    })
    expect(percentMode[0]?.text).toBe('—')
    expect(percentMode[0]?.percentText).toBe('')
    expect(percentMode[0]?.ticks).toEqual([])

    const bothMode = buildGaugeViews({
      config: {
        readout: 'both',
        scale: { ticks: true, tickCount: 4 },
        [GAUGE_ITEMS_KEY]: [{ label: '压力', min: 100, max: 50 }],
      },
      rows: [{ value: 75 }],
      slots: undefined,
    })
    expect(bothMode[0]?.text).toBe('75')
    expect(bothMode[0]?.percentText).toBe('')
    expect(bothMode[0]?.ticks).toEqual([])
  })
})

/** 验证地图重复站点在列表重排时的键稳定性。 */
describe('geo-map 同名同坐标站点去重键', () => {
  /** 验证重排含重复默认站点的列表不产生重复键告警或残留节点。 */
  it('重排含重复默认站点的列表时不泄漏幽灵节点', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const wrapper = mount(GeoMapComponent, {
      props: {
        config: {
          markers: [{ label: '上海', lng: 121.47, lat: 31.23 }, {}, {}],
        },
        values: {},
      },
    })
    expect(wrapper.findAll('g.geo-map__marker')).toHaveLength(3)

    await wrapper.setProps({
      config: {
        markers: [{}, {}, { label: '上海', lng: 121.47, lat: 31.23 }],
      },
    })
    await nextTick()

    expect(wrapper.findAll('g.geo-map__marker')).toHaveLength(3)
    expect(
      warn.mock.calls.some((args) =>
        String(args[0]).includes('Duplicate keys'),
      ),
    ).toBe(false)
    wrapper.unmount()
  })
})

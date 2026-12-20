/** @fileoverview 验证结果视图中权重条缩放基准、取数触顶方向说明及列角色文案映射。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ResultView from '@/pages/Modeling/Canvas/components/ResultView.vue'

// 小系数线性回归模型示例载荷
const TINY_MODEL = {
  model: {
    kind: 'model',
    algo: 'linear',
    task: 'regression',
    hyper_params: {},
    feature_keys: ['power', 'temp'],
    target_key: 'y',
    serving_channel: 'json',
    fitted: { coef: { power: 0.0012, temp: -0.0003 }, intercept: 0 },
  },
}

/**
 * 构造指定键名与角色的列元数据。
 * @param key 列标识与显示名
 * @param role 列角色编码
 */
function columnOf(key: string, role: string) {
  return {
    key,
    name: key,
    dtype: 'string',
    role,
    unit: '',
    null_ratio: 0,
    n_unique: 2,
    min: null,
    max: null,
    mean: null,
    p50: null,
  }
}

// 标记为已触顶的数据帧示例载荷
const TRUNCATED = {
  frame: {
    kind: 'frame',
    shape: { rows: 500, cols: 1 },
    columns: [columnOf('note', 'ignored')],
    index_name: 'ts',
    index_head: [],
    head: [],
    rows_truncated: false,
    cols_truncated: false,
    provenance: {
      table_codes: ['energy_log'],
      since: '2026-01-01T00:00:00Z',
      until: null,
      is_truncated: true,
    },
  },
}

/** 模型权重条相对最大系数缩放的展示契约。 */
describe('权重条的基准', () => {
  /** 验证全部系数小于 1 时最大系数条仍占满单侧上限。 */
  it('系数都远小于 1 时，最大的那根仍旧占满半边', () => {
    const wrapper = mount(ResultView, { props: { payload: TINY_MODEL } })

    const widths = wrapper
      .findAll('.dt-ml-model__bar')
      .map((bar) => bar.attributes('style') ?? '')
    expect(widths[0]).toContain('width: 50%')
  })

  /** 验证其余系数条宽度按与最大系数的绝对值比例计算。 */
  it('其余各根按与最大值的比例收，不是一律贴边', () => {
    const wrapper = mount(ResultView, { props: { payload: TINY_MODEL } })

    const second = wrapper.findAll('.dt-ml-model__bar')[1]?.attributes('style')
    expect(second).toContain('width: 12.5%')
  })

  /** 验证系数全为 0 时所有条宽均为 0%。 */
  it('系数全是 0 时不除以 0，条子收成 0 宽', () => {
    const zeroed = {
      model: {
        ...TINY_MODEL.model,
        fitted: { coef: { power: 0, temp: 0 }, intercept: 0 },
      },
    }
    const wrapper = mount(ResultView, { props: { payload: zeroed } })

    const widths = wrapper
      .findAll('.dt-ml-model__bar')
      .map((bar) => bar.attributes('style') ?? '')
    expect(widths.every((style) => style.includes('width: 0%'))).toBe(true)
  })
})

/** 取数触顶告警文案方向契约。 */
describe('取数触顶的方向', () => {
  /** 验证触顶提示明确说明保留最新并舍弃更早数据。 */
  it('说清丢的是更早那批、留下的是最新那批', () => {
    const text = mount(ResultView, { props: { payload: TRUNCATED } }).text()

    expect(text).toContain('最新')
    expect(text).toContain('更早')
    expect(text).not.toContain('靠后')
  })
})

/** 列角色标签映射契约。 */
describe('列角色表', () => {
  /** 验证 ignored 列角色展示可读中文标签。 */
  it('后端真会产出的 ignored 认得出来，不是一个空徽标', () => {
    const text = mount(ResultView, { props: { payload: TRUNCATED } }).text()

    expect(text).toContain('不参与建模')
  })
})

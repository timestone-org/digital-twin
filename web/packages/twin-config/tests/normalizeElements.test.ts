/** @fileoverview 信息牌、立体箭头与能量流的归一化及读值缝合对齐测试。 */
import { describe, expect, it } from 'vitest'

import {
  flattenPanelFields,
  normalizeArrow,
  normalizeFlow,
  normalizePanel,
} from '../src/normalizeElements'
import {
  EMPTY_ARROW_VALUES,
  EMPTY_FLOW_VALUES,
  EMPTY_PANEL_VALUES,
  stitchArrowValues,
  stitchFlowValues,
  stitchPanelValues,
} from '../src/twinMath'
import { normalizeTwinConfig } from '../src/normalize'
import { detailPanelOf } from '../src/partFields'
import type { TwinArrow, TwinFlowLink, TwinPanel } from '../src/types'

/**
 * 归一化单个信息牌配置并断言结果非空。
 * @param raw 原始信息牌配置
 * @param index 原始数组下标
 */
function panel(raw: unknown, index = 0): TwinPanel {
  const built = normalizePanel(raw, index)
  if (built === null) throw new Error('这份输入本该归一出一张信息牌')
  return built
}

/**
 * 归一化单个箭头配置并断言结果非空。
 * @param raw 原始箭头配置
 * @param index 原始数组下标
 */
function arrow(raw: unknown, index = 0): TwinArrow {
  const built = normalizeArrow(raw, index)
  if (built === null) throw new Error('这份输入本该归一出一个箭头')
  return built
}

/**
 * 归一化单条能量流配置并断言结果非空。
 * @param raw 原始能量流配置
 * @param index 原始数组下标
 */
function flow(raw: unknown, index = 0): TwinFlowLink {
  const built = normalizeFlow(raw, index)
  if (built === null) throw new Error('这份输入本该归一出一条能量流')
  return built
}

/** 验证信息牌样式、布局、字段与阈值档的归一化规则。 */
describe('信息牌', () => {
  /** 验证部件详情可继承指定场景信息牌的外观并保留自身字段。 */
  it('详情跟随指定场景牌的外观，保留部件的字段及其绑定身份', () => {
    const cfg = normalizeTwinConfig({
      panels: [
        {
          id: 'p',
          style: {
            variant: 'hud',
            accent: '#66d9ec',
            columns: 2,
            background: '#102739',
            fontScale: 1.4,
            corners: true,
            width: 220,
            scale: 0.7,
          },
        },
      ],
      parts: [
        {
          id: 'unit',
          detail: {
            stylePanelId: 'p',
            scaleWithViewport: true,
            fields: [{ key: 'temp', label: '出口温度' }],
          },
        },
      ],
    })
    const part = cfg.parts[0]
    if (!part) throw new Error('缺少部件')
    expect(part.detail.scaleWithViewport).toBe(true)
    const flat = detailPanelOf(part, cfg.panels)
    expect(flat.style).toMatchObject({
      variant: 'hud',
      accent: '#66d9ec',
      background: '#102739',
      columns: 2,
      fontScale: 1.4,
      corners: true,
      width: 0,
      scale: 1,
      orient: 'center',
    })
    expect(flat.id).toBe('unit')
    expect(flat.fields).toEqual(part.detail.fields)
  })

  /** 验证部件详情默认风格与显式风格保留。 */
  it('部件详情缺省沿用信号矩阵和单列，已有风格与列数不变', () => {
    const parts = normalizeTwinConfig({
      parts: [
        { id: 'new' },
        { id: 'saved', detail: { variant: 'glass', columns: 3 } },
      ],
    }).parts
    const fresh = parts[0]
    const saved = parts[1]
    if (fresh === undefined || saved === undefined) throw new Error('缺少部件')

    expect(detailPanelOf(fresh).style).toMatchObject({
      variant: 'matrix',
      columns: 1,
      width: 0,
      height: 0,
      density: 'compact',
    })
    expect(detailPanelOf(saved).style).toMatchObject({
      variant: 'glass',
      columns: 3,
    })
  })

  /** 验证非对象信息牌条目会被丢弃。 */
  it('非对象条目丢掉', () => {
    expect(normalizePanel('nope', 0)).toBeNull()
  })

  /** 验证信息牌默认样式变体、朝向与强调色。 */
  it('风格缺省是信号矩阵、上方、跟随主题强调色', () => {
    const style = panel({}).style
    expect(style.variant).toBe('matrix')
    expect(style.orient).toBe('top')
    expect(style.accent).toBe('--accent-primary')
  })

  /** 验证信息牌旋转角度默认值与合法值保留。 */
  it('旋转缺省是零，给了就照给的来', () => {
    expect(panel({}).rotation).toEqual([0, 0, 0])
    expect(panel({ rotation: [10, -45, 90] }).rotation).toEqual([10, -45, 90])
    expect(panel({ rotation: 'nope' }).rotation).toEqual([0, 0, 0])
  })

  /** 验证信息牌宽度与字号缩放的边界夹取。 */
  it('宽度 0 表示自适应，字号缩放有上下限', () => {
    expect(panel({ style: { width: -5 } }).style.width).toBe(0)
    expect(panel({ style: { fontScale: 99 } }).style.fontScale).toBe(3)
    expect(panel({ style: { fontScale: 0 } }).style.fontScale).toBe(0.5)
  })

  /** 验证信息牌整体缩放倍率夹取区间。 */
  it('整体大小能压到 0.1，越界的夹回区间', () => {
    expect(panel({ style: { scale: 0.1 } }).style.scale).toBe(0.1)
    expect(panel({ style: { scale: 0.01 } }).style.scale).toBe(0.1)
    expect(panel({ style: { scale: 99 } }).style.scale).toBe(5)
    expect(panel({}).style.scale).toBe(1)
  })

  /** 验证未知变体与朝向回落到默认值。 */
  it('不认识的变体与朝向都回落到缺省', () => {
    const style = panel({
      style: { variant: 'neon', orient: 'diagonal' },
    }).style
    expect(style.variant).toBe('matrix')
    expect(style.orient).toBe('top')
  })

  /** 验证字段缺少键名时按原始下标生成默认键。 */
  it('字段缺 key 时按下标铸一个', () => {
    const fields = panel({ fields: [{}, { key: 'temp' }] }).fields
    expect(fields.map((item) => item.key)).toEqual(['field-0', 'temp'])
  })

  /** 验证字段小数位取整夹取与默认值。 */
  it('字段小数位四舍五入并夹进上限，取不到即不定位数', () => {
    const fields = panel({
      fields: [{ decimals: '2.6' }, { decimals: 99 }, {}],
    }).fields
    expect(fields.map((item) => item.decimals)).toEqual([3, 10, null])
  })

  /** 验证信息牌版式与装饰项默认值。 */
  it('版式与装饰缺省使用信号矩阵的单列紧凑外观', () => {
    const style = panel({}).style
    expect(style.height).toBe(0)
    expect(style.columns).toBe(1)
    expect(style.density).toBe('compact')
    expect(style.scan).toBe(true)
    expect(style.corners).toBe(true)
    expect(style.grid).toBe(false)
  })

  /** 验证信息牌与部件详情列数均按整数取整。 */
  it('列数取整，信息牌与部件详情同一口径', () => {
    expect(panel({ style: { columns: 2.5 } }).style.columns).toBe(3)
    expect(panel({ style: { columns: 2.4 } }).style.columns).toBe(2)
    const detail = normalizeTwinConfig({
      parts: [{ id: 'p', detail: { columns: 2.5 } }],
    }).parts[0]?.detail
    expect(detail?.columns).toBe(3)
  })

  /** 验证列数、高度与密度的边界夹取及回落。 */
  it('列数与高度夹进上下限，不认识的密度回落', () => {
    expect(panel({ style: { columns: 99 } }).style.columns).toBe(4)
    expect(panel({ style: { columns: 0 } }).style.columns).toBe(1)
    expect(panel({ style: { height: -20 } }).style.height).toBe(0)
    expect(panel({ style: { height: 9999 } }).style.height).toBe(1200)
    expect(panel({ style: { density: 'airy' } }).style.density).toBe('compact')
  })

  /** 验证已保存的风格、布局与关闭装饰项原样保留。 */
  it('已保存的风格、布局与显式关闭的装饰保持原值', () => {
    const style = {
      variant: 'glass',
      orient: 'left',
      density: 'loose',
      columns: 3,
      width: 360,
      height: 180,
      fontScale: 1.2,
      scale: 2,
      scan: false,
      corners: false,
      animate: false,
      grid: true,
      pulse: true,
    }
    expect(panel({ style }).style).toMatchObject(style)
  })

  /** 验证副标题与页脚去空白并缺省为空串。 */
  it('副标题与页脚缺省为空串，两端空白去掉', () => {
    expect(panel({}).subtitle).toBe('')
    expect(panel({}).footnote).toBe('')
    expect(panel({ subtitle: '  SECTOR 04  ' }).subtitle).toBe('SECTOR 04')
  })

  /** 验证字段展示类型缺省与未知值均回落为文本。 */
  it('字段画法缺省是文本，不认识的回落到文本', () => {
    const fields = panel({
      fields: [{}, { kind: 'radar' }, { kind: 'gauge' }],
    }).fields
    expect(fields.map((item) => item.kind)).toEqual(['text', 'text', 'gauge'])
  })

  /** 验证字段量程默认值与显式范围保留。 */
  it('量程缺省 0–100，给了就照给的来', () => {
    expect(panel({ fields: [{}] }).fields[0]?.min).toBe(0)
    expect(panel({ fields: [{}] }).fields[0]?.max).toBe(100)
    const ranged = panel({ fields: [{ min: 20, max: 40 }] }).fields[0]
    expect([ranged?.min, ranged?.max]).toEqual([20, 40])
  })

  /** 验证倒置量程原样保留供配置诊断识别。 */
  it('颠倒的量程原样留着，交给配置体检去报', () => {
    const built = panel({ fields: [{ min: 80, max: 20 }] }).fields[0]
    expect([built?.min, built?.max]).toEqual([80, 20])
  })

  /** 验证阈值档过滤无效项并按原始下标生成标识。 */
  it('阈值档缺 at 的丢掉，缺 id 的按下标铸一个，超上限截断', () => {
    const levels = panel({
      fields: [
        {
          levels: [{ tone: 'danger' }, { at: 60 }, { at: 80, tone: 'danger' }],
        },
      ],
    }).fields[0]?.levels
    expect(levels?.map((item) => item.at)).toEqual([60, 80])
    expect(levels?.map((item) => item.id)).toEqual(['level-1', 'level-2'])
    expect(levels?.[0]?.tone).toBe('warning')
  })

  /** 验证阈值档保留原始输入顺序。 */
  it('阈值档不重排，原样保留文档序', () => {
    const levels = panel({
      fields: [{ levels: [{ at: 80 }, { at: 20 }, { at: 50 }] }],
    }).fields[0]?.levels
    expect(levels?.map((item) => item.at)).toEqual([80, 20, 50])
  })
})

/** 验证信息牌字段扁平化顺序及与绑定值缝合的对齐关系。 */
describe('扁平化后的文档序', () => {
  const panels = [
    panel({ id: 'p1', fields: [{ key: 'a' }, { key: 'b' }] }, 0),
    panel({ id: 'p2', fields: [{ key: 'c' }] }, 1),
  ]

  /** 验证字段按信息牌与字段顺序扁平化。 */
  it('按牌、再按牌内字段的顺序摊平', () => {
    expect(flattenPanelFields(panels).map((item) => item.valueKey)).toEqual([
      'p1::a',
      'p1::b',
      'p2::c',
    ])
  })

  /** 验证取值键包含信息牌标识以避免同名字段冲突。 */
  it('取值键带上牌 id，重名字段不互相覆盖', () => {
    const same = [
      panel({ id: 'p1', fields: [{ key: 'temp' }] }, 0),
      panel({ id: 'p2', fields: [{ key: 'temp' }] }, 1),
    ]
    const stitched = stitchPanelValues(flattenPanelFields(same), [
      { value: 1 },
      { value: 2 },
    ])
    expect(stitched).toEqual({
      'p1::temp': { value: 1 },
      'p2::temp': { value: 2 },
    })
  })

  /** 验证缝合行按扁平化字段顺序映射。 */
  it('第 i 行喂给摊平后的第 i 个字段，不是第 i 张牌', () => {
    const stitched = stitchPanelValues(flattenPanelFields(panels), [
      { value: 10 },
      { value: 20 },
      { value: 30 },
    ])
    expect(stitched['p2::c']).toEqual({ value: 30 })
  })

  /** 验证无数据时返回共享冻结空对象。 */
  it('一个值都没有时返回同一个冻结空引用', () => {
    expect(stitchPanelValues(flattenPanelFields(panels), undefined)).toBe(
      EMPTY_PANEL_VALUES,
    )
  })
})

/** 验证立体箭头的归一化规则与读值缝合。 */
describe('立体箭头', () => {
  /** 验证箭头朝向默认使用正 Y 方向向量。 */
  it('朝向缺省是 +Y，不留一个零向量', () => {
    expect(arrow({}).direction).toEqual([0, 1, 0])
  })

  /** 验证箭头长度与宽度夹取到合法正值区间。 */
  it('长宽夹进区间，0 与负数画不出东西', () => {
    expect(arrow({ length: 0 }).length).toBe(0.01)
    expect(arrow({ width: -2 }).width).toBe(0.01)
    expect(arrow({ length: 1e6 }).length).toBe(100)
  })

  /** 验证箭头绑定行按文档序缝合。 */
  it('第 i 行喂给文档序第 i 个箭头', () => {
    const arrows = [arrow({ id: 'a1' }, 0), arrow({ id: 'a2' }, 1)]
    expect(stitchArrowValues(arrows, [{ value: 1 }, { value: 2 }])).toEqual({
      a1: { value: 1 },
      a2: { value: 2 },
    })
  })

  /** 验证无数据时返回共享冻结空对象。 */
  it('没有值时返回同一个冻结空引用', () => {
    expect(stitchArrowValues([arrow({ id: 'a1' })], [])).toBe(
      EMPTY_ARROW_VALUES,
    )
  })
})

/** 验证能量流的归一化规则与读值缝合。 */
describe('能量流', () => {
  /** 验证路径锚点去除空白并过滤空字符串。 */
  it('路径锚点去空白、丢空串', () => {
    expect(flow({ pathAnchors: [' a ', '', 'b'] }).pathAnchors).toEqual([
      'a',
      'b',
    ])
  })

  /** 验证路径锚点保留重复与顺序且重复归一化幂等。 */
  it('路径锚点保留重复与次序，归一化两遍结果不变', () => {
    const once = flow({ pathAnchors: ['a', 'b', 'c', 'a'] })

    expect(once.pathAnchors).toEqual(['a', 'b', 'c', 'a'])
    expect(flow({ pathAnchors: once.pathAnchors }).pathAnchors).toEqual(
      once.pathAnchors,
    )
  })

  /** 验证任一子槽有值时即产出能量流条目。 */
  it('两个子槽有一个有值就产出条目', () => {
    const flows = [flow({ id: 'f1' })]
    expect(stitchFlowValues(flows, [{ intensity: 5 }])).toEqual({
      f1: { intensity: 5, active: undefined },
    })
  })

  /** 验证两个子槽均为空时返回共享冻结空对象。 */
  it('两个子槽都没有时不产出条目', () => {
    expect(stitchFlowValues([flow({ id: 'f1' })], [{}])).toBe(EMPTY_FLOW_VALUES)
  })

  /** 验证能量流绑定行按文档序缝合。 */
  it('第 i 行喂给文档序第 i 条流', () => {
    const flows = [flow({ id: 'f1' }, 0), flow({ id: 'f2' }, 1)]
    const stitched = stitchFlowValues(flows, [
      { intensity: 1, active: true },
      { intensity: 2, active: false },
    ])
    expect(stitched['f2']).toEqual({ intensity: 2, active: false })
  })
})

/** 验证三类元素集成进整份配置后的行为。 */
describe('三类元素接进整份配置', () => {
  /** 验证丢弃非对象条目并按原始下标生成标识。 */
  it('非对象条目一并丢掉，幸存者的铸造 id 带原始下标', () => {
    const config = normalizeTwinConfig({
      panels: ['x', {}],
      arrows: [null, {}],
      flows: [3, {}],
    })
    expect(config.panels[0]?.id).toBe('panel-1')
    expect(config.arrows[0]?.id).toBe('arrow-1')
    expect(config.flows[0]?.id).toBe('flow-1')
  })

  /** 验证整份配置重复归一化保持幂等。 */
  it('归一化跑两遍与跑一遍结果相同', () => {
    const once = normalizeTwinConfig({
      panels: [{ fields: [{ key: 'a' }] }],
      arrows: [{ direction: [0, 0, 0] }],
      flows: [{ pathAnchors: ['a', 'b'] }],
    })
    expect(normalizeTwinConfig(once)).toEqual(once)
  })
})

/**
 * @fileoverview 信息牌 / 箭头 / 能量流的归一化与取值对齐。
 *
 * ⚠ 这里守的核心是**扁平化后的文档序**：信息牌的值按「把所有牌的字段摊平之后
 * 的第 i 个」对齐，按「第 i 张牌」对齐会让多字段的牌之后每一行整体错位——
 * 而错位之后每个字段都有值，只是全都接错了对象。
 */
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

function panel(raw: unknown, index = 0): TwinPanel {
  const built = normalizePanel(raw, index)
  if (built === null) throw new Error('这份输入本该归一出一张信息牌')
  return built
}

function arrow(raw: unknown, index = 0): TwinArrow {
  const built = normalizeArrow(raw, index)
  if (built === null) throw new Error('这份输入本该归一出一个箭头')
  return built
}

function flow(raw: unknown, index = 0): TwinFlowLink {
  const built = normalizeFlow(raw, index)
  if (built === null) throw new Error('这份输入本该归一出一条能量流')
  return built
}

describe('信息牌', () => {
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

  it('非对象条目丢掉', () => {
    expect(normalizePanel('nope', 0)).toBeNull()
  })

  it('风格缺省是信号矩阵、上方、跟随主题强调色', () => {
    const style = panel({}).style
    expect(style.variant).toBe('matrix')
    expect(style.orient).toBe('top')
    expect(style.accent).toBe('--accent-primary')
  })

  // 存量配置没有这个字段：缺省必须是零旋转，否则老大屏的牌集体歪掉
  it('旋转缺省是零，给了就照给的来', () => {
    expect(panel({}).rotation).toEqual([0, 0, 0])
    expect(panel({ rotation: [10, -45, 90] }).rotation).toEqual([10, -45, 90])
    expect(panel({ rotation: 'nope' }).rotation).toEqual([0, 0, 0])
  })

  it('宽度 0 表示自适应，字号缩放有上下限', () => {
    expect(panel({ style: { width: -5 } }).style.width).toBe(0)
    expect(panel({ style: { fontScale: 99 } }).style.fontScale).toBe(3)
    expect(panel({ style: { fontScale: 0 } }).style.fontScale).toBe(0.5)
  })

  // ⚠ 自动定出来的大小按模型对角线的一成算，大厂区上一成仍很占地方；
  //   下限停在 0.2 时用户「调到最小还是大」
  it('整体大小能压到 0.1，越界的夹回区间', () => {
    expect(panel({ style: { scale: 0.1 } }).style.scale).toBe(0.1)
    expect(panel({ style: { scale: 0.01 } }).style.scale).toBe(0.1)
    expect(panel({ style: { scale: 99 } }).style.scale).toBe(5)
    expect(panel({}).style.scale).toBe(1)
  })

  it('不认识的变体与朝向都回落到缺省', () => {
    const style = panel({
      style: { variant: 'neon', orient: 'diagonal' },
    }).style
    expect(style.variant).toBe('matrix')
    expect(style.orient).toBe('top')
  })

  it('字段缺 key 时按下标铸一个', () => {
    const fields = panel({ fields: [{}, { key: 'temp' }] }).fields
    expect(fields.map((item) => item.key)).toEqual(['field-0', 'temp'])
  })

  it('字段小数位四舍五入并夹进上限，取不到即不定位数', () => {
    const fields = panel({
      fields: [{ decimals: '2.6' }, { decimals: 99 }, {}],
    }).fields
    expect(fields.map((item) => item.decimals)).toEqual([3, 10, null])
  })

  it('版式与装饰缺省使用信号矩阵的单列紧凑外观', () => {
    const style = panel({}).style
    expect(style.height).toBe(0)
    expect(style.columns).toBe(1)
    expect(style.density).toBe('compact')
    expect(style.scan).toBe(true)
    expect(style.corners).toBe(true)
    expect(style.grid).toBe(false)
  })

  // ⚠ 样式表只认 data-columns 为整数的那几档：2.5 一个选择器都匹配不上，静默退成单列
  it('列数取整，信息牌与部件详情同一口径', () => {
    expect(panel({ style: { columns: 2.5 } }).style.columns).toBe(3)
    expect(panel({ style: { columns: 2.4 } }).style.columns).toBe(2)
    const detail = normalizeTwinConfig({
      parts: [{ id: 'p', detail: { columns: 2.5 } }],
    }).parts[0]?.detail
    expect(detail?.columns).toBe(3)
  })

  it('列数与高度夹进上下限，不认识的密度回落', () => {
    expect(panel({ style: { columns: 99 } }).style.columns).toBe(4)
    expect(panel({ style: { columns: 0 } }).style.columns).toBe(1)
    expect(panel({ style: { height: -20 } }).style.height).toBe(0)
    expect(panel({ style: { height: 9999 } }).style.height).toBe(1200)
    expect(panel({ style: { density: 'airy' } }).style.density).toBe('compact')
  })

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

  it('副标题与页脚缺省为空串，两端空白去掉', () => {
    expect(panel({}).subtitle).toBe('')
    expect(panel({}).footnote).toBe('')
    expect(panel({ subtitle: '  SECTOR 04  ' }).subtitle).toBe('SECTOR 04')
  })

  // ⚠ 换画法不改行数：八种画法都只吃一个值，既有绑定不会跟着错位
  it('字段画法缺省是文本，不认识的回落到文本', () => {
    const fields = panel({
      fields: [{}, { kind: 'radar' }, { kind: 'gauge' }],
    }).fields
    expect(fields.map((item) => item.kind)).toEqual(['text', 'text', 'gauge'])
  })

  it('量程缺省 0–100，给了就照给的来', () => {
    expect(panel({ fields: [{}] }).fields[0]?.min).toBe(0)
    expect(panel({ fields: [{}] }).fields[0]?.max).toBe(100)
    const ranged = panel({ fields: [{ min: 20, max: 40 }] }).fields[0]
    expect([ranged?.min, ranged?.max]).toEqual([20, 40])
  })

  // ⚠ 颠倒的量程不纠正：改成合法值等于替用户猜他要哪一头，而图形会照着猜的画
  it('颠倒的量程原样留着，交给配置体检去报', () => {
    const built = panel({ fields: [{ min: 80, max: 20 }] }).fields[0]
    expect([built?.min, built?.max]).toEqual([80, 20])
  })

  it('阈值档缺 at 的丢掉，缺 id 的按下标铸一个，超上限截断', () => {
    const levels = panel({
      fields: [
        {
          levels: [{ tone: 'danger' }, { at: 60 }, { at: 80, tone: 'danger' }],
        },
      ],
    }).fields[0]?.levels
    expect(levels?.map((item) => item.at)).toEqual([60, 80])
    // ⚠ 铸出来的 id 按**原始下标**走，丢掉的那一档不让后面的整体前移：
    //   同一份输入永远得到同一批 id，重跑一次归一化不会换一套列表键
    expect(levels?.map((item) => item.id)).toEqual(['level-1', 'level-2'])
    expect(levels?.[0]?.tone).toBe('warning')
  })

  // ⚠ 归一化偷偷重排会让用户改一个数字、整列跟着跳位；取档本就与先后无关
  it('阈值档不重排，原样保留文档序', () => {
    const levels = panel({
      fields: [{ levels: [{ at: 80 }, { at: 20 }, { at: 50 }] }],
    }).fields[0]?.levels
    expect(levels?.map((item) => item.at)).toEqual([80, 20, 50])
  })
})

describe('扁平化后的文档序', () => {
  const panels = [
    panel({ id: 'p1', fields: [{ key: 'a' }, { key: 'b' }] }, 0),
    panel({ id: 'p2', fields: [{ key: 'c' }] }, 1),
  ]

  it('按牌、再按牌内字段的顺序摊平', () => {
    expect(flattenPanelFields(panels).map((item) => item.valueKey)).toEqual([
      'p1::a',
      'p1::b',
      'p2::c',
    ])
  })

  // ⚠ 两张牌上都有一个叫 temp 的字段是常事，只用字段 key 会互相覆盖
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

  it('第 i 行喂给摊平后的第 i 个字段，不是第 i 张牌', () => {
    const stitched = stitchPanelValues(flattenPanelFields(panels), [
      { value: 10 },
      { value: 20 },
      { value: 30 },
    ])
    expect(stitched['p2::c']).toEqual({ value: 30 })
  })

  it('一个值都没有时返回同一个冻结空引用', () => {
    expect(stitchPanelValues(flattenPanelFields(panels), undefined)).toBe(
      EMPTY_PANEL_VALUES,
    )
  })
})

describe('立体箭头', () => {
  // ⚠ 零向量 normalize 出 NaN，整个箭头会从画面上消失
  it('朝向缺省是 +Y，不留一个零向量', () => {
    expect(arrow({}).direction).toEqual([0, 1, 0])
  })

  it('长宽夹进区间，0 与负数画不出东西', () => {
    expect(arrow({ length: 0 }).length).toBe(0.01)
    expect(arrow({ width: -2 }).width).toBe(0.01)
    expect(arrow({ length: 1e6 }).length).toBe(100)
  })

  it('第 i 行喂给文档序第 i 个箭头', () => {
    const arrows = [arrow({ id: 'a1' }, 0), arrow({ id: 'a2' }, 1)]
    expect(stitchArrowValues(arrows, [{ value: 1 }, { value: 2 }])).toEqual({
      a1: { value: 1 },
      a2: { value: 2 },
    })
  })

  it('没有值时返回同一个冻结空引用', () => {
    expect(stitchArrowValues([arrow({ id: 'a1' })], [])).toBe(
      EMPTY_ARROW_VALUES,
    )
  })
})

describe('能量流', () => {
  it('路径锚点去空白、丢空串', () => {
    expect(flow({ pathAnchors: [' a ', '', 'b'] }).pathAnchors).toEqual([
      'a',
      'b',
    ])
  })

  // ⚠ 往返、回环都靠同一个锚点重复出现：去重的话 A→B→C→A 存下来只剩 A→B→C，环永远合不上
  it('路径锚点保留重复与次序，归一化两遍结果不变', () => {
    const once = flow({ pathAnchors: ['a', 'b', 'c', 'a'] })

    expect(once.pathAnchors).toEqual(['a', 'b', 'c', 'a'])
    expect(flow({ pathAnchors: once.pathAnchors }).pathAnchors).toEqual(
      once.pathAnchors,
    )
  })

  // 只绑了强度没绑激活是常见配法，要求两个都有会让那条流永远静止
  it('两个子槽有一个有值就产出条目', () => {
    const flows = [flow({ id: 'f1' })]
    expect(stitchFlowValues(flows, [{ intensity: 5 }])).toEqual({
      f1: { intensity: 5, active: undefined },
    })
  })

  it('两个子槽都没有时不产出条目', () => {
    expect(stitchFlowValues([flow({ id: 'f1' })], [{}])).toBe(EMPTY_FLOW_VALUES)
  })

  it('第 i 行喂给文档序第 i 条流', () => {
    const flows = [flow({ id: 'f1' }, 0), flow({ id: 'f2' }, 1)]
    const stitched = stitchFlowValues(flows, [
      { intensity: 1, active: true },
      { intensity: 2, active: false },
    ])
    expect(stitched['f2']).toEqual({ intensity: 2, active: false })
  })
})

describe('三类元素接进整份配置', () => {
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

  it('归一化跑两遍与跑一遍结果相同', () => {
    const once = normalizeTwinConfig({
      panels: [{ fields: [{ key: 'a' }] }],
      arrows: [{ direction: [0, 0, 0] }],
      flows: [{ pathAnchors: ['a', 'b'] }],
    })
    expect(normalizeTwinConfig(once)).toEqual(once)
  })
})

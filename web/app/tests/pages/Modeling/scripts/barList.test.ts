/** @fileoverview 验证横条图的缩放基准、零线定位、多种模式几何计算及退化输入处理。 */
import { describe, expect, it } from 'vitest'

import {
  buildBarList,
  MAX_BAR_ROWS,
  type BarListItem,
  type BarListOptions,
  type BarListView,
} from '@/pages/Modeling/Canvas/scripts/barList'

const PAIR_LABELS: readonly [string, string] = ['之前', '之后'] // 默认对比标签

/**
 * 按默认配置构建横条图视图数据。
 * @param items 条目数据列表
 * @param extra 覆盖的视图选项
 */
function view(
  items: readonly BarListItem[],
  extra: Partial<BarListOptions> = {},
): BarListView {
  return buildBarList(items, {
    mode: 'single',
    unit: '',
    pairLabels: PAIR_LABELS,
    reference: null,
    threshold: null,
    maxItems: MAX_BAR_ROWS,
    ...extra,
  })
}

/**
 * 提取全部横条片段的宽度样式。
 * @param built 横条图视图数据
 */
function widths(built: BarListView): string[] {
  return built.rows.flatMap((row) =>
    row.pieces.map((piece) => piece.style.width),
  )
}

/**
 * 提取全部横条片段的左偏移样式。
 * @param built 横条图视图数据
 */
function lefts(built: BarListView): string[] {
  return built.rows.flatMap((row) =>
    row.pieces.map((piece) => piece.style.left),
  )
}

/** 验证横条长度缩放基准规则。 */
describe('条长的基准', () => {
  /** 验证缩放基准采用实际最大值而非固定常数。 */
  it('基准是实际最大值，不是钉死的 1', () => {
    const built = view([
      { name: 'a', value: 0.0012 },
      { name: 'b', value: 0.0003 },
    ])

    expect(widths(built)).toEqual(['100%', '25%'])
  })

  /** 验证全部为零值时横条宽度与偏移均为零。 */
  it('全零时不除以 0，条子收成 0 宽', () => {
    const built = view([
      { name: 'a', value: 0 },
      { name: 'b', value: 0 },
    ])

    expect(widths(built)).toEqual(['0%', '0%'])
    expect(lefts(built)).toEqual(['0%', '0%'])
  })

  /** 验证单项数据占满整条宽度。 */
  it('只有一项时它就占满', () => {
    expect(widths(view([{ name: 'a', value: 3 }]))).toEqual(['100%'])
  })

  /** 验证全部值相同时各横条等宽占满。 */
  it('全是同一个值时三条一样长', () => {
    const built = view([
      { name: 'a', value: 5 },
      { name: 'b', value: 5 },
      { name: 'c', value: 5 },
    ])

    expect(widths(built)).toEqual(['100%', '100%', '100%'])
  })
})

/** 验证负值绘制与零线定位行为。 */
describe('负值与零线', () => {
  /** 验证全负数据下零线位于右端且条形向左延伸。 */
  it('全负时零线贴在右端，条子从零往左长', () => {
    const built = view([
      { name: 'a', value: -2 },
      { name: 'b', value: -1 },
    ])

    expect(built.rules).toEqual([
      { key: 'zero', kind: 'zero', style: { left: '100%' } },
    ])
    expect(lefts(built)).toEqual(['0%', '50%'])
    expect(widths(built)).toEqual(['100%', '50%'])
  })

  /** 验证正负混合时零线位于数值零对应的比例位置。 */
  it('正负混合时零线落在轴上真正的零处', () => {
    const built = view([
      { name: 'a', value: 3 },
      { name: 'b', value: -1 },
    ])

    expect(built.rules[0]?.style.left).toBe('25%')
    expect(built.rows[0]?.pieces[0]?.style).toEqual({
      left: '25%',
      width: '75%',
    })
    expect(built.rows[1]?.pieces[0]?.style).toEqual({
      left: '0%',
      width: '25%',
    })
  })

  /** 验证无负值时不生成零线。 */
  it('没有负值就不画零线——零就是左边缘，再画一条是噪声', () => {
    expect(view([{ name: 'a', value: 2 }]).rules).toEqual([])
  })

  /** 验证存在负值时图例包含零线说明。 */
  it('有负值时图例里点出零线，颜色之外还有一行字', () => {
    const built = view([{ name: 'a', value: -1 }])

    expect(built.legend.map((one) => one.label)).toContain('零线')
  })
})

/** 验证缺失数值与单位展示规则。 */
describe('算不出来就说算不出来', () => {
  /** 验证空值显示占位符且不生成横条。 */
  it('值是 null 时读数是「—」而不是 0', () => {
    const built = view([{ name: 'a', value: null }])

    expect(built.rows[0]?.text).toBe('—')
    expect(built.rows[0]?.pieces).toEqual([])
  })

  /** 验证空值不干扰其余有效值的比例定标。 */
  it('null 不参与定标：另一根仍按自己的量占满', () => {
    const built = view([
      { name: 'a', value: null },
      { name: 'b', value: 4 },
    ])

    expect(widths(built)).toEqual(['100%'])
  })

  /** 验证数值缺失时不附加单位文本。 */
  it('一个数都算不出来时连单位都不挂', () => {
    const built = view([{ name: 'a', value: null }], { unit: 'kW' })

    expect(built.rows[0]?.text).toBe('—')
  })

  /** 验证有效数值正确附加单位文本。 */
  it('算得出来时单位只挂一次', () => {
    const built = view([{ name: 'a', value: 3 }], { unit: 'kW' })

    expect(built.rows[0]?.text).toBe('3 kW')
  })
})

/** 验证条目数量上限与截断计数行为。 */
describe('截断', () => {
  const many = Array.from({ length: 70 }, (_, seat) => ({
    name: `c${seat}`,
    value: seat + 1,
  }))

  /** 验证超过上限时仅保留前六十项并统计隐藏数。 */
  it('超过上限只画 60 项，剩下多少条明说出来', () => {
    const built = view(many)

    expect(built.rows).toHaveLength(60)
    expect(built.shown).toBe(60)
    expect(built.hidden).toBe(10)
  })

  /** 验证传入大于上限的值仍会被夹紧至六十项。 */
  it('调用方把上限调到 200 也照样夹回 60', () => {
    expect(view(many, { maxItems: 200 }).rows).toHaveLength(60)
  })

  /** 验证上限为零时至少保留一项。 */
  it('上限给 0 时至少画一项，不是画成空图', () => {
    expect(view(many, { maxItems: 0 }).rows).toHaveLength(1)
  })

  /** 验证未超上限时隐藏数为零。 */
  it('没超上限时不报截断', () => {
    expect(view([{ name: 'a', value: 1 }]).hidden).toBe(0)
  })
})

/** 验证空输入、长名称与重名键处理。 */
describe('空列表与长名字', () => {
  /** 验证空列表返回空行、空参考线与空图例。 */
  it('一项都没有时行、线、图例全空', () => {
    const built = view([])

    expect(built.rows).toEqual([])
    expect(built.rules).toEqual([])
    expect(built.legend).toEqual([])
  })

  /** 验证长名称原样透传不被截断。 */
  it('名字长也原样带出去，截断是版式的事不是取数的事', () => {
    const long = '1#冷冻水泵出口温度与回水温度的差值折算后的读数'
    expect(view([{ name: long, value: 1 }]).rows[0]?.name).toBe(long)
  })

  /** 验证同名条目生成互不冲突的键名。 */
  it('同名两项不撞 key', () => {
    const built = view([
      { name: '温度', value: 1 },
      { name: '温度', value: 2 },
    ])

    expect(built.rows.map((row) => row.key)).toEqual(['温度', '温度·2'])
  })
})

/** 验证前后对比模式的数据与图例生成。 */
describe('pairs：前后对比', () => {
  const items: BarListItem[] = [{ name: '空值率', before: 0.5, after: 0.25 }]

  /** 验证前后两条片段分占上下带并区分色调。 */
  it('之前空心、之后实心，各占一条带', () => {
    const built = view(items, { mode: 'pairs' })

    expect(built.rows[0]?.pieces).toEqual([
      {
        key: '空值率:before',
        tone: 'before',
        band: 'top',
        style: { left: '0%', width: '100%' },
      },
      {
        key: '空值率:after',
        tone: 'primary',
        band: 'bottom',
        style: { left: '0%', width: '50%' },
      },
    ])
  })

  /** 验证前后对比读数按箭头拼接展示。 */
  it('读数把前后并排写出来', () => {
    expect(view(items, { mode: 'pairs' }).rows[0]?.text).toBe('0.5 → 0.25')
  })

  /** 验证单侧缺失时仅绘制有效侧并显示占位符。 */
  it('一侧算不出来时那一条不画，读数写「—」', () => {
    const built = view([{ name: 'x', before: null, after: 0.25 }], {
      mode: 'pairs',
    })

    expect(built.rows[0]?.pieces).toHaveLength(1)
    expect(built.rows[0]?.text).toBe('— → 0.25')
  })

  /** 验证自定义对比标签正确写入图例。 */
  it('两侧的名字由调用方定，图例里各占一条', () => {
    const built = view(items, {
      mode: 'pairs',
      pairLabels: ['基线', '打乱后'],
    })

    expect(built.legend).toEqual([
      { key: 'before', kind: 'before', label: '基线' },
      { key: 'after', kind: 'primary', label: '打乱后' },
    ])
  })
})

/** 验证堆叠占比模式的段布局与图例去重。 */
describe('stacked：三分与占比', () => {
  const item: BarListItem = {
    name: '对齐',
    segments: [
      { label: '两边都有', value: 10 },
      { label: '左有右无', value: 5 },
      { label: '右侧没被用上', value: 5 },
    ],
  }

  /** 验证各段首尾相接并按总和缩放。 */
  it('各段首尾相接，按总长定标', () => {
    const built = view([item], { mode: 'stacked' })

    expect(built.rows[0]?.pieces.map((piece) => piece.style)).toEqual([
      { left: '0%', width: '50%' },
      { left: '50%', width: '25%' },
      { left: '75%', width: '25%' },
    ])
  })

  /** 验证未指定色调时按默认顺序分配语义色。 */
  it('没指定语义色时按固定顺序取，丢弃段落在斜纹那一档', () => {
    const built = view([item], { mode: 'stacked' })

    expect(built.rows[0]?.pieces.map((piece) => piece.tone)).toEqual([
      'primary',
      'dropped',
      'neutral',
    ])
  })

  /** 验证读数显示总长且图例按段顺序列出名称。 */
  it('读数是总长，图例逐段列出段名', () => {
    const built = view([item], { mode: 'stacked' })

    expect(built.rows[0]?.text).toBe('20')
    expect(built.legend.map((one) => one.label)).toEqual([
      '两边都有',
      '左有右无',
      '右侧没被用上',
    ])
  })

  /** 验证值为空的片段被跳过而不影响汇总。 */
  it('算不出来的那一段跳过，不当 0 长画', () => {
    const built = view(
      [
        {
          name: 'x',
          segments: [
            { label: 'a', value: null },
            { label: 'b', value: 4 },
          ],
        },
      ],
      { mode: 'stacked' },
    )

    expect(built.rows[0]?.pieces).toHaveLength(1)
    expect(built.rows[0]?.text).toBe('4')
  })

  /** 验证自定义语义色优先于默认配色顺序。 */
  it('调用方指定的语义色压过默认顺序', () => {
    const built = view(
      [
        {
          name: 'x',
          segments: [
            { label: '在界内', value: 8 },
            { label: '越界', value: 2, tone: 'danger' },
          ],
        },
      ],
      { mode: 'stacked' },
    )

    expect(built.rows[0]?.pieces.map((piece) => piece.tone)).toEqual([
      'primary',
      'danger',
    ])
    expect(built.legend.map((one) => one.kind)).toEqual(['primary', 'danger'])
  })

  /** 验证多行同名分段在图例中仅列一次。 */
  it('多行共用同一组段名时，图例只列一遍', () => {
    const built = view(
      [
        { name: 'a', segments: [{ label: '留下', value: 3 }] },
        { name: 'b', segments: [{ label: '留下', value: 4 }] },
      ],
      { mode: 'stacked' },
    )

    expect(built.legend).toHaveLength(1)
  })

  /** 验证缺少 segments 字段时显示占位符且无图例。 */
  it('整个 segments 都没给时算作「—」，不是画一条零长', () => {
    const built = view([{ name: 'x' }], { mode: 'stacked' })

    expect(built.rows[0]?.text).toBe('—')
    expect(built.rows[0]?.pieces).toEqual([])
    expect(built.legend).toEqual([])
  })

  /** 验证空 segments 数组显示占位符且不生成片段。 */
  it('一段都算不出来时整行是「—」', () => {
    const built = view([{ name: 'x', segments: [] }], { mode: 'stacked' })

    expect(built.rows[0]?.text).toBe('—')
    expect(built.rows[0]?.pieces).toEqual([])
  })
})

/** 验证区间条模式的上下界与标记点计算。 */
describe('range：区间条', () => {
  const item: BarListItem = { name: '温度', low: 1, mid: 3, high: 5, mark: 4 }

  /** 验证区间条及中位数、均值标记的百分比定位。 */
  it('条子从下界画到上界，中位数与均值各自打点', () => {
    const built = view([item], { mode: 'range' })

    expect(built.rows[0]?.pieces[0]?.style).toEqual({
      left: '20%',
      width: '80%',
    })
    expect(built.rows[0]?.tick).toEqual({ left: '60%' })
    expect(built.rows[0]?.dot).toEqual({ left: '80%' })
  })

  /** 验证区间读数格式与两种标记图例项。 */
  it('读数写成上下界，图例点出两种记号', () => {
    const built = view([item], { mode: 'range' })

    expect(built.rows[0]?.text).toBe('1 ~ 5')
    expect(built.legend.map((one) => one.label)).toEqual(['中位数', '均值'])
  })

  /** 验证缺少一端时不绘制区间条但保留现有标记。 */
  it('缺一端就不画条，但另有的记号照画', () => {
    const built = view([{ name: 'x', low: 1, high: null, mid: 2 }], {
      mode: 'range',
    })

    expect(built.rows[0]?.pieces).toEqual([])
    expect(built.rows[0]?.tick).toEqual({ left: '100%' })
    expect(built.rows[0]?.text).toBe('1 ~ —')
  })

  /** 验证无中位数与均值时图例保持为空。 */
  it('没有中位数与均值时图例里不摆这两条', () => {
    const built = view([{ name: 'x', low: 1, high: 2 }], { mode: 'range' })

    expect(built.legend).toEqual([])
  })
})

/** 验证误差棒、参考线与阈值线的定标和输出。 */
describe('误差棒与参考线', () => {
  /** 验证误差棒参与比例定标并输出带正负号读数。 */
  it('重复多次的散布画成误差棒，且把轴撑到它的两端', () => {
    const built = view([{ name: 'a', value: 2, spread: 0.5 }])

    expect(built.rows[0]?.whisker).toEqual({ left: '60%', width: '40%' })
    expect(built.rows[0]?.text).toBe('2 ± 0.5')
  })

  /** 验证散布为零时不绘制误差棒且省略正负号。 */
  it('散布是 0 时不画误差棒，读数也不带 ±', () => {
    const built = view([{ name: 'a', value: 2, spread: 0 }])

    expect(built.rows[0]?.whisker).toBeNull()
    expect(built.rows[0]?.text).toBe('2')
  })

  /** 验证非单值模式不生成误差棒。 */
  it('只有 single 档有误差棒', () => {
    const built = view([{ name: 'a', before: 1, after: 2, spread: 1 }], {
      mode: 'pairs',
    })

    expect(built.rows[0]?.whisker).toBeNull()
  })

  /** 验证阈值线参与定标并同时输出位置与标签。 */
  it('阈值线参与定标，落位与标签一起给出来', () => {
    const built = view([{ name: 'a', value: 1 }], {
      threshold: { value: 2, label: '阈值 θ=2' },
    })

    expect(widths(built)).toEqual(['50%'])
    expect(built.rules).toEqual([
      { key: 'threshold', kind: 'threshold', style: { left: '100%' } },
    ])
    expect(built.ruleLabels.map((one) => one.label)).toEqual(['阈值 θ=2'])
  })

  /** 验证参考线与阈值线可同时独立绘制。 */
  it('参考线与阈值线可以并存，各画各的', () => {
    const built = view([{ name: 'a', value: 4 }], {
      reference: { value: 1, label: '均值' },
      threshold: { value: 2, label: '阈值' },
    })

    expect(built.rules.map((rule) => rule.kind)).toEqual([
      'reference',
      'threshold',
    ])
    expect(built.rules.map((rule) => rule.style.left)).toEqual(['25%', '50%'])
  })
})

/** 验证参考线与阈值线标签的定位、避让与对齐规则。 */
describe('竖线的名字跟着线走', () => {
  /** 验证标签定位百分比与对应竖线一致。 */
  it('名字挂在线的正上方，落位与线同一个百分数', () => {
    const built = view([{ name: 'a', value: 4 }], {
      threshold: { value: 1, label: '入选线 1' },
    })

    expect(built.ruleLabels).toEqual([
      {
        key: 'threshold',
        kind: 'threshold',
        label: '入选线 1',
        place: 'mid',
        row: 0,
        style: { left: '25%' },
      },
    ])
    expect(built.rules[0]?.style.left).toBe('25%')
  })

  /** 验证带标签竖线不再重复进入图例。 */
  it('名字不再进图例，图例里也就不剩两个长得差不多的色块', () => {
    const built = view([{ name: 'a', value: 4 }], {
      reference: { value: 1, label: '均值 1' },
      threshold: { value: 2, label: '入选线 2' },
    })

    expect(built.legend).toEqual([])
    expect(built.ruleLabels.map((one) => one.kind)).toEqual([
      'reference',
      'threshold',
    ])
  })

  /** 验证间距充足的两条竖线标签排在同一行。 */
  it('离得远的两条名字摆在同一行', () => {
    const built = view([{ name: 'a', value: 4 }], {
      reference: { value: 1, label: '均值' },
      threshold: { value: 3, label: '阈值' },
    })

    expect(built.ruleLabels.map((one) => one.row)).toEqual([0, 0])
    expect(built.ruleRows).toBe(1)
  })

  /** 验证间距较近的两条竖线标签分行避让。 */
  it('挨得近的两条上下错开，不叠在一处', () => {
    const built = view([{ name: 'a', value: 0.42 }], {
      reference: { value: 0.12, label: '平均分 0.12' },
      threshold: { value: 0.1, label: '入选线 0.1' },
    })

    expect(built.ruleLabels.map((one) => one.row)).toEqual([1, 0])
    expect(built.ruleRows).toBe(2)
  })

  /** 验证靠近轴两端的标签采用单边对齐。 */
  it('贴着两端的名字改成单边对齐', () => {
    const built = view([{ name: 'a', value: 4 }], {
      reference: { value: 0, label: '零基准' },
      threshold: { value: 4, label: '上界 4' },
    })

    expect(built.ruleLabels.map((one) => one.place)).toEqual(['start', 'end'])
  })

  /** 验证零线标签不进入竖线标签栏而保留在图例中。 */
  it('零线不进这一栏——它没有名字，仍旧靠图例那行字', () => {
    const built = view([{ name: 'a', value: -1 }])

    expect(built.ruleLabels).toEqual([])
    expect(built.ruleRows).toBe(1)
    expect(built.legend.map((one) => one.label)).toEqual(['零线'])
  })

  /** 验证无参考线与阈值线时标签栏为空。 */
  it('一条线都没配时这一栏是空的', () => {
    const built = view([{ name: 'a', value: 1 }])

    expect(built.ruleLabels).toEqual([])
    expect(built.ruleRows).toBe(1)
  })
})

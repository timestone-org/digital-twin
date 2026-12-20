/**
 * @fileoverview 验证信息牌卡片的页眉页脚、多种展示画法、阈值与量程状态、走势与升降角标、
 * 装饰层以及引线和锚点的渲染契约。
 */
import type {
  TwinPanel,
  TwinPanelField,
  TwinPanelValues,
} from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import { buildPanelCard, paintPanelField } from '../src/panelCard'
import { SERIES_LENGTH } from '../src/panelChart'

// 默认可见性配置
const VISIBLE = {
  visible: true,
  hideBelow: null,
  hideAbove: null,
  fade: null,
} as const

// 默认卡片样式配置
const STYLE = {
  variant: 'card',
  orient: 'center',
  accent: '--accent-primary',
  background: '',
  width: 0,
  height: 0,
  columns: 1,
  density: 'normal',
  scan: false,
  corners: false,
  grid: false,
  fontScale: 1,
  scale: 1,
  animate: false,
  pulse: false,
} as const

/**
 * 构造测试用信息牌字段配置。
 * @param overrides 需要覆盖的字段配置项
 */
function field(overrides: Partial<TwinPanelField> = {}): TwinPanelField {
  return {
    key: 'f1',
    label: '温度',
    unit: '',
    prefix: '',
    decimals: null,
    staticText: '',
    kind: 'text',
    min: 0,
    max: 100,
    levels: [],
    ...overrides,
  }
}

/**
 * 构造测试用信息牌配置。
 * @param overrides 需要覆盖的信息牌配置项
 */
function panel(overrides: Partial<TwinPanel> = {}): TwinPanel {
  return {
    id: 'p1',
    name: '',
    subtitle: '',
    footnote: '',
    anchorId: '',
    position: [0, 0, 0],
    offset: [0, 0, 0],
    rotation: [0, 0, 0],
    fields: [field()],
    billboard: 'face',
    style: { ...STYLE },
    visibility: { ...VISIBLE },
    ...overrides,
  }
}

/**
 * 构建测试信息牌并应用初始实时值。
 * @param over 需要覆盖的信息牌配置项
 * @param values 用于刷新的实时读数集合
 */
function render(over: Partial<TwinPanel> = {}, values: TwinPanelValues = {}) {
  const built = buildPanelCard(panel(over))
  for (const view of built.fields) paintPanelField(view, values)
  return built
}

/** 验证页眉与页脚的显示条件、悬停提示及文本转义行为。 */
describe('页眉与页脚', () => {
  /** 验证字段名称与实时读数的悬停提示随值变化同步更新。 */
  it('完整名称与读数可悬停读取，并随实时值更新', () => {
    const { card, fields } = render(
      {
        name: '冷却循环系统信息板',
        fields: [field({ label: '冷却循环系统出水温度', unit: '℃' })],
      },
      { 'p1::f1': { value: '12345678901234567890' } },
    )
    const value = card.querySelector<HTMLElement>('.twin-panel__value')

    expect(card.querySelector<HTMLElement>('.twin-panel__label')?.title).toBe(
      '冷却循环系统出水温度',
    )
    expect(value?.title).toBe('12345678901234567890 ℃')
    for (const view of fields) paintPanelField(view, { 'p1::f1': { value: 0 } })
    expect(value?.title).toBe('0 ℃')
    for (const view of fields) paintPanelField(view, {})
    expect(value?.title).toBe('— ℃')
  })

  /** 验证标题与副标题均为空时不渲染页眉。 */
  it('标题与副标题都空时不画页眉', () => {
    expect(render().card.querySelector('.twin-panel__head')).toBeNull()
  })

  /** 验证仅有副标题时仍渲染页眉区域。 */
  it('只有副标题也画页眉', () => {
    const { card } = render({ subtitle: 'SECTOR 04' })

    expect(card.querySelector('.twin-panel__eyebrow')?.textContent).toBe(
      'SECTOR 04',
    )
    expect(card.querySelector('.twin-panel__title')).toBeNull()
  })

  /** 验证页脚文案为空时不渲染底栏。 */
  it('页脚文案空时不画底栏', () => {
    expect(render().card.querySelector('.twin-panel__foot')).toBeNull()
    expect(
      render({ footnote: 'OPC-UA / NODE-042' }).card.querySelector(
        '.twin-panel__note',
      )?.textContent,
    ).toBe('OPC-UA / NODE-042')
  })

  /** 验证副标题与页脚内容按纯文本渲染，避免被解析为标记。 */
  it('副标题与页脚里的尖括号是文本，不是标记', () => {
    const { card } = render({
      subtitle: '<img src=x onerror=alert(1)>',
      footnote: '<script>alert(2)</script>',
    })

    expect(card.querySelector('img')).toBeNull()
    expect(card.querySelector('script')).toBeNull()
    expect(card.textContent).toContain('<img')
  })
})

/** 验证八种字段画法的结构与显示格式。 */
describe('八种画法', () => {
  /** 验证每种字段画法均写入对应的行类型属性。 */
  it('画法落成行上的 data-kind', () => {
    for (const kind of [
      'text',
      'hero',
      'bar',
      'gauge',
      'sparkline',
      'bars',
      'dot',
      'delta',
    ] as const) {
      const { card } = render({ fields: [field({ kind })] })
      const row = card.querySelector<HTMLElement>('.twin-panel__row')
      expect(row?.dataset.kind).toBe(kind)
    }
  })

  /** 验证进度条与仪表画法分别渲染对应轨道和圆环结构。 */
  it('进度条建一条槽，仪表建一个圆环', () => {
    expect(
      render({ fields: [field({ kind: 'bar' })] }).card.querySelector(
        '.twin-panel__track',
      ),
    ).not.toBeNull()
    expect(
      render({ fields: [field({ kind: 'gauge' })] }).card.querySelector(
        '.twin-panel__ring',
      ),
    ).not.toBeNull()
  })

  /** 验证趋势线与柱群画法分别渲染折线图和完整柱槽。 */
  it('趋势线建一张 svg，柱群建满一排柱子', () => {
    const spark = render({ fields: [field({ kind: 'sparkline' })] })
    expect(spark.card.querySelector('.twin-panel__spark')).not.toBeNull()

    const bars = render({ fields: [field({ kind: 'bars' })] })
    expect(bars.card.querySelectorAll('.twin-panel__bars > i')).toHaveLength(
      SERIES_LENGTH,
    )
  })

  /** 验证状态灯与升降档画法分别渲染指示灯和角标。 */
  it('状态灯有灯，升降档有角标', () => {
    expect(
      render({ fields: [field({ kind: 'dot' })] }).card.querySelector(
        '.twin-panel__dot',
      ),
    ).not.toBeNull()
    expect(
      render({ fields: [field({ kind: 'delta' })] }).card.querySelector(
        '.twin-panel__delta',
      ),
    ).not.toBeNull()
  })

  /** 验证大字档将数值与单位分离，并将前缀展示在标签中。 */
  it('大字档数值与单位分开，前缀提进标签', () => {
    const { card } = render(
      { fields: [field({ kind: 'hero', prefix: '出口', unit: '℃' })] },
      { 'p1::f1': { value: 25.4 } },
    )

    expect(card.querySelector('.twin-panel__num')?.textContent).toBe('25.4')
    expect(card.querySelector('.twin-panel__unit')?.textContent).toBe('℃')
    expect(card.querySelector('.twin-panel__label')?.textContent).toBe(
      '出口 温度',
    )
  })

  /** 验证文本档将前缀、数值与单位合并展示。 */
  it('文本档仍是前缀数值单位拼成的一串', () => {
    const { card } = render(
      { fields: [field({ prefix: '出口', unit: '℃', decimals: 1 })] },
      { 'p1::f1': { value: 25.46 } },
    )

    expect(card.querySelector('.twin-panel__value')?.textContent).toBe(
      '出口 25.5 ℃',
    )
  })
})

/** 验证阈值档位判定与量程占比属性行为。 */
describe('阈值档与量程', () => {
  /** 验证命中阈值档位时在字段行写入对应状态语气。 */
  it('命中的档落成行上的 data-tone', () => {
    const built = render(
      {
        fields: [
          field({
            kind: 'bar',
            levels: [
              { id: 'l1', at: 60, tone: 'warning' },
              { id: 'l2', at: 80, tone: 'danger' },
            ],
          }),
        ],
      },
      { 'p1::f1': { value: 90 } },
    )

    const row = built.card.querySelector<HTMLElement>('.twin-panel__row')
    expect(row?.dataset.tone).toBe('danger')
  })

  /** 验证未命中阈值档位时不保留状态语气属性。 */
  it('没命中任何一档时不留 data-tone', () => {
    const built = render(
      { fields: [field({ levels: [{ id: 'l1', at: 60, tone: 'danger' }] })] },
      { 'p1::f1': { value: 10 } },
    )

    const row = built.card.querySelector<HTMLElement>('.twin-panel__row')
    expect(row?.dataset.tone).toBeUndefined()
  })

  /** 验证有效量程读数写入对应的填充比例变量。 */
  it('量程占比落成行上的 --tp-fill', () => {
    const built = render(
      { fields: [field({ kind: 'bar', min: 0, max: 200 })] },
      { 'p1::f1': { value: 50 } },
    )
    const row = built.card.querySelector<HTMLElement>('.twin-panel__row')

    expect(row?.style.getPropertyValue('--tp-fill')).toBe('0.250')
  })

  /** 验证无效读数时清除已有的量程填充比例。 */
  it('量程画不出来时把占比摘掉，不留残值', () => {
    const built = buildPanelCard(
      panel({ fields: [field({ kind: 'bar', min: 0, max: 100 })] }),
    )
    const view = built.fields[0]
    if (view === undefined) throw new Error('本该建出一行')

    paintPanelField(view, { 'p1::f1': { value: 50 } })
    paintPanelField(view, { 'p1::f1': { value: Number.NaN } })

    expect(view.row.style.getPropertyValue('--tp-fill')).toBe('')
  })
})

/** 验证走势序列的采样数量限制、去重与占位语义。 */
describe('走势序列', () => {
  /** 验证持续收值时只保留最近上限数量的走势点。 */
  it('每收一个读数攒一个点，超过上限只留最近的', () => {
    const built = buildPanelCard(
      panel({ fields: [field({ kind: 'sparkline' })] }),
    )
    const view = built.fields[0]
    if (view === undefined) throw new Error('本该建出一行')

    for (let step = 0; step < SERIES_LENGTH + 8; step += 1) {
      paintPanelField(view, { 'p1::f1': { value: step } })
    }

    const drawn = built.card
      .querySelector('.twin-panel__spark-line')
      ?.getAttribute('points')
    expect(drawn?.split(' ')).toHaveLength(SERIES_LENGTH)
  })

  /** 验证重复推送相同读数时不会追加重复走势点。 */
  it('同一读数重推时不重复攒点', () => {
    const built = buildPanelCard(
      panel({ fields: [field({ kind: 'sparkline' })] }),
    )
    const view = built.fields[0]
    if (view === undefined) throw new Error('本该建出一行')

    paintPanelField(view, { 'p1::f1': { value: 5 } })
    paintPanelField(view, { 'p1::f1': { value: 7 } })
    paintPanelField(view, { 'p1::f1': { value: 7 } })

    const drawn = built.card
      .querySelector('.twin-panel__spark-line')
      ?.getAttribute('points')
    expect(drawn?.split(' ')).toHaveLength(2)
  })

  /** 验证仅有一个走势点时不绘制折线。 */
  it('只有一个点时不画线', () => {
    const built = render(
      { fields: [field({ kind: 'sparkline' })] },
      { 'p1::f1': { value: 5 } },
    )

    expect(
      built.card
        .querySelector('.twin-panel__spark-line')
        ?.getAttribute('points'),
    ).toBe('')
  })

  /** 验证缺失或非法读数不会在柱群中占用有效高度。 */
  it('取不到读数的那一轮不占位', () => {
    const built = buildPanelCard(panel({ fields: [field({ kind: 'bars' })] }))
    const view = built.fields[0]
    if (view === undefined) throw new Error('本该建出一行')

    paintPanelField(view, {})
    paintPanelField(view, { 'p1::f1': { value: Number.NaN } })

    const filled = [...built.card.querySelectorAll('.twin-panel__bars > i')]
      .filter((bar) => bar instanceof HTMLElement)
      .filter((bar) => bar.style.getPropertyValue('--tp-bar') !== '0.000')
    expect(filled).toHaveLength(0)
  })

  /** 验证无需走势序列的画法不创建迷你图对象。 */
  it('不吃序列的画法不建迷你图', () => {
    const built = buildPanelCard(panel({ fields: [field({ kind: 'bar' })] }))

    expect(built.fields[0]?.chart).toBeNull()
  })
})

/** 验证升降角标随读数变化的方向判定。 */
describe('升降角标', () => {
  /** 验证后续读数高于或低于前值时分别标记上升和下降。 */
  it('比上一次高是升，低是降', () => {
    const built = buildPanelCard(panel({ fields: [field({ kind: 'delta' })] }))
    const view = built.fields[0]
    if (view === undefined) throw new Error('本该建出一行')

    paintPanelField(view, { 'p1::f1': { value: 10 } })
    paintPanelField(view, { 'p1::f1': { value: 20 } })
    expect(view.deltaEl?.dataset.dir).toBe('up')

    paintPanelField(view, { 'p1::f1': { value: 5 } })
    expect(view.deltaEl?.dataset.dir).toBe('down')
  })

  /** 验证相同读数重复推送时保持上一次升降方向。 */
  it('同一读数重推时保留上一次的升降', () => {
    const built = buildPanelCard(panel({ fields: [field({ kind: 'delta' })] }))
    const view = built.fields[0]
    if (view === undefined) throw new Error('本该建出一行')

    paintPanelField(view, { 'p1::f1': { value: 5 } })
    paintPanelField(view, { 'p1::f1': { value: 7 } })
    paintPanelField(view, { 'p1::f1': { value: 7 } })

    expect(view.deltaEl?.dataset.dir).toBe('up')
  })

  /** 验证首个有效读数不输出上升或下降方向。 */
  it('第一个读数不判升降', () => {
    const built = render(
      { fields: [field({ kind: 'delta' })] },
      { 'p1::f1': { value: 10 } },
    )

    const mark = built.card.querySelector<HTMLElement>('.twin-panel__delta')
    expect(mark?.dataset.dir).toBe('flat')
  })
})

/** 验证无读数状态下的空值标记与占位呈现。 */
describe('还没有读数时', () => {
  /** 验证无读数的字段行写入空状态标记。 */
  it('没有读数的行落一个 data-empty，样式表拿它显骨架', () => {
    const built = render({ fields: [field({ kind: 'gauge' })] })
    const row = built.card.querySelector<HTMLElement>('.twin-panel__row')

    expect(row?.dataset.empty).toBe('on')
  })

  /** 验证读数到达后移除字段行的空状态标记。 */
  it('读数一到就把这个标记摘掉', () => {
    const built = buildPanelCard(panel({ fields: [field({ kind: 'gauge' })] }))
    const view = built.fields[0]
    if (view === undefined) throw new Error('本该建出一行')

    paintPanelField(view, {})
    expect(view.row.dataset.empty).toBe('on')

    paintPanelField(view, { 'p1::f1': { value: 40 } })
    expect(view.row.dataset.empty).toBeUndefined()
  })

  /** 验证趋势线在无读数时仍保留容器并标记为空。 */
  it('趋势线在没有读数时也留着盒子，不是一片空白', () => {
    const built = render({ fields: [field({ kind: 'sparkline' })] })
    const box = built.card.querySelector<HTMLElement>('.twin-panel__spark-box')

    expect(box).not.toBeNull()
    expect(box?.dataset.empty).toBe('on')
  })

  /** 验证柱群区分无读数空槽与有效零值。 */
  it('柱群在没有读数时标成空槽，与「读数为零」区分开', () => {
    const built = buildPanelCard(panel({ fields: [field({ kind: 'bars' })] }))
    const view = built.fields[0]
    if (view === undefined) throw new Error('本该建出一行')
    const bars = built.card.querySelector<HTMLElement>('.twin-panel__bars')

    paintPanelField(view, {})
    expect(bars?.dataset.empty).toBe('on')

    paintPanelField(view, { 'p1::f1': { value: 0 } })
    expect(bars?.dataset.empty).toBe('off')
  })
})

/** 验证卡片版式属性、外壳层与各装饰节点独立渲染。 */
describe('版式与装饰', () => {
  /** 验证密度与列数配置写入卡片属性。 */
  it('密度与列数落成卡片属性', () => {
    const { card } = render({
      style: { ...STYLE, density: 'loose', columns: 3 },
    })

    expect(card.dataset.density).toBe('loose')
    expect(card.dataset.columns).toBe('3')
  })

  /** 验证卡片包含独立外壳层且卡片本身不设置裁切。 */
  it('每张卡片都有一层外壳，底与切角画在它身上', () => {
    const { card } = render({ style: { ...STYLE, variant: 'precision' } })

    expect(card.querySelector('.twin-panel__shell')).not.toBeNull()
    expect(card.style.clipPath).toBe('')
  })

  /** 验证三类装饰按配置开关各自独立生成节点。 */
  it('三层装饰各出一个节点，开哪个出哪个', () => {
    const none = render()
    expect(none.card.querySelector('.twin-panel__scan')).toBeNull()
    expect(none.card.querySelector('.twin-panel__corners')).toBeNull()
    expect(none.card.querySelector('.twin-panel__grid')).toBeNull()

    const all = render({
      style: { ...STYLE, scan: true, corners: true, grid: true },
    })
    expect(all.card.querySelector('.twin-panel__scan')).not.toBeNull()
    expect(all.card.querySelector('.twin-panel__corners')).not.toBeNull()
    expect(all.card.querySelector('.twin-panel__grid')).not.toBeNull()
  })

  /** 验证战术 HUD 变体与四角括号装饰可同时存在。 */
  it('战术 HUD 配上四角括号时两件装饰同时在', () => {
    const { card } = render({
      style: { ...STYLE, variant: 'hud', corners: true },
    })

    expect(card.classList.contains('twin-panel--hud')).toBe(true)
    expect(card.querySelector('.twin-panel__corners')).not.toBeNull()
  })
})

/** 验证不同朝向模式下的引线与锚点呈现。 */
describe('引线与锚点', () => {
  /** 验证居中档不渲染引线与锚点标记。 */
  it('居中档不画引线，也不画锚点标记', () => {
    const { mount } = render()

    expect(mount.querySelector('.twin-panel-lead')).toBeNull()
    expect(mount.querySelector('.twin-panel-anchor')).toBeNull()
  })

  /** 验证非居中档渲染引线、锚点标记及方向属性。 */
  it('非居中档画引线与锚点标记，方向落成挂点属性', () => {
    const { mount } = render({ style: { ...STYLE, orient: 'top' } })

    expect(mount.dataset.orient).toBe('top')
    expect(mount.querySelector('.twin-panel-lead')).not.toBeNull()
    expect(mount.querySelector('.twin-panel-anchor')).not.toBeNull()
  })
})

/** 验证缺失、非有限、异常及陈旧读数的回退与状态语义。 */
describe('取不到数时', () => {
  /** 验证带前缀字段收到非有限数值时仍回退静态文案。 */
  it('配了前缀的字段收到非有限数时仍退回静态文案', () => {
    const { card } = render(
      { fields: [field({ prefix: '出口', unit: '℃', staticText: '待接入' })] },
      { 'p1::f1': { value: Number.NaN } },
    )

    expect(card.querySelector('.twin-panel__value')?.textContent).toBe(
      '出口 待接入 ℃',
    )
  })

  /** 验证既无实时值也无静态文案时显示占位符。 */
  it('两样都没有时说取不到，不留一块空白', () => {
    const { card } = render()

    expect(card.querySelector('.twin-panel__value')?.textContent).toBe('—')
  })

  /** 验证未绑定与已绑定字段在 pending、error 或空读数下的展示语义。 */
  it('未绑定字段保留 staticText，已绑定但 pending/error/空读数时渲染占位符不回退假读数', () => {
    const { card } = render(
      {
        fields: [
          field({ key: 'unbound', staticText: '额定 50' }),
          field({ key: 'pending', staticText: '额定 50', unit: '℃' }),
          field({ key: 'error', kind: 'hero', staticText: '25.0', unit: '℃' }),
          field({ key: 'emptyOk', staticText: '额定 50' }),
        ],
      },
      {
        'p1::pending': { value: undefined, state: 'pending' },
        'p1::error': { value: 99, state: 'error' },
        'p1::emptyOk': { value: null, state: 'ok' },
      },
    )
    const rows = [...card.querySelectorAll<HTMLElement>('.twin-panel__row')]
    expect(rows[0]?.querySelector('.twin-panel__value')?.textContent).toBe(
      '额定 50',
    )
    expect(rows[0]?.dataset.slotState).toBeUndefined()
    expect(rows[1]?.querySelector('.twin-panel__value')?.textContent).toBe(
      '— ℃',
    )
    expect(rows[1]?.dataset.slotState).toBe('pending')
    expect(rows[1]?.dataset.empty).toBe('on')
    expect(rows[2]?.querySelector('.twin-panel__num')?.textContent).toBe('—')
    expect(rows[2]?.dataset.slotState).toBe('error')
    expect(rows[2]?.dataset.empty).toBe('on')
    expect(rows[3]?.querySelector('.twin-panel__value')?.textContent).toBe('—')
    expect(rows[3]?.dataset.empty).toBe('on')
  })

  /** 验证陈旧读数保留末次有效值且不污染走势与升降方向。 */
  it('陈旧读数保留最后已知值并标 data-stale，同值切换陈旧不污染走势与升降', () => {
    const built = buildPanelCard(
      panel({
        fields: [
          field({ key: 'spark', kind: 'sparkline', unit: '℃' }),
          field({ key: 'delta', kind: 'delta' }),
        ],
      }),
    )
    const [spark, delta] = built.fields
    if (spark === undefined || delta === undefined) throw new Error('缺少字段')

    paintPanelField(spark, { 'p1::spark': { value: 20, state: 'ok' } })
    paintPanelField(spark, { 'p1::spark': { value: 30, state: 'ok' } })
    paintPanelField(delta, { 'p1::delta': { value: 10, state: 'ok' } })
    paintPanelField(delta, { 'p1::delta': { value: 25, state: 'ok' } })

    paintPanelField(spark, {
      'p1::spark': { value: 30, state: 'ok', isStale: true },
    })
    paintPanelField(delta, {
      'p1::delta': { value: 25, state: 'ok', isStale: true },
    })

    expect(spark.valueEl.textContent).toBe('30 ℃')
    expect(spark.row.dataset.stale).toBe('on')
    expect(spark.valueEl.title).toContain('过期')
    expect(
      built.card
        .querySelector('.twin-panel__spark-line')
        ?.getAttribute('points')
        ?.split(' '),
    ).toHaveLength(2)
    expect(delta.row.dataset.stale).toBe('on')
    expect(delta.deltaEl?.dataset.dir).toBe('up')

    paintPanelField(spark, { 'p1::spark': { value: 30, state: 'ok' } })
    expect(spark.row.dataset.stale).toBeUndefined()
    expect(spark.valueEl.title).toBe('30 ℃')
  })

  /** 验证状态与开关字段在异常态清除旧状态、陈旧态保留末次状态。 */
  it('状态与开关字段在 pending/error 时清除残留状态，陈旧时保留最后状态并标 data-stale', () => {
    const built = buildPanelCard(
      panel({
        fields: [
          field({ key: 's1', kind: 'status' }),
          field({ key: 's2', kind: 'switch' }),
        ],
      }),
    )
    const [statusView, switchView] = built.fields
    if (statusView === undefined || switchView === undefined) {
      throw new Error('缺少状态字段')
    }

    paintPanelField(statusView, {
      'p1::s1': { value: 1, state: 'ok', isStale: true },
    })
    expect(statusView.valueEl.textContent).toBe('开启')
    expect(statusView.row.dataset.state).toBe('on')
    expect(statusView.row.dataset.stale).toBe('on')
    expect(statusView.row.getAttribute('aria-label')).toContain('过期')

    paintPanelField(switchView, {
      'p1::s2': { value: 1, state: 'error' },
    })
    expect(switchView.valueEl.textContent).toBe('未知')
    expect(switchView.row.dataset.state).toBe('unknown')
    expect(switchView.row.dataset.slotState).toBe('error')
    expect(switchView.row.dataset.stale).toBeUndefined()
  })
})

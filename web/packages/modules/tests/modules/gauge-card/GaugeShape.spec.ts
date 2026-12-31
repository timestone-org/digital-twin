/**
 * @fileoverview 验证五档仪表图形的渲染结构、零值空填充、渐变色标、刻度与指针契约。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'

import GaugeShape from '../../../src/modules/gauge-card/GaugeShape.vue'
import {
  buildGaugeViews,
  gaugeFieldKey,
  GAUGE_ITEMS_KEY,
  type GaugeView,
} from '../../../src/modules/gauge-card/gauges'
import {
  readGaugeLook,
  type GaugeLook,
} from '../../../src/modules/gauge-card/look'
import { GAUGE_SHAPE_VALUES } from '../../../src/modules/gauge-card/options'

/**
 * 构建单个测试仪表视图模型。
 * @param config 覆盖的模块配置
 * @param value 仪表读数值
 * @param itemOver 覆盖的条目配置
 */
function viewOf(
  config: Record<string, unknown> = {},
  value: unknown = 42,
  itemOver: Record<string, unknown> = {},
): GaugeView {
  const views = buildGaugeViews({
    config: {
      ...config,
      [GAUGE_ITEMS_KEY]: [
        { label: '给水流量', unit: 'kW', min: 0, max: 100, ...itemOver },
      ],
    },
    rows: [{ value }],
    slots: { [gaugeFieldKey(0, 'value')]: { state: 'ok' } },
  })
  const view = views[0]
  if (view === undefined) throw new Error('这一块一个仪表都没摊出来')
  return view
}

/**
 * 解析仪表外观配置模型。
 * @param config 覆盖的模块配置
 */
function lookOf(config: Record<string, unknown> = {}): GaugeLook {
  return readGaugeLook(config)
}

/**
 * 挂载仪表图形组件。
 * @param config 覆盖的模块配置
 * @param value 仪表读数值
 */
function render(
  config: Record<string, unknown> = {},
  value: unknown = 42,
): ReturnType<typeof mount> {
  return mount(GaugeShape, {
    props: { view: viewOf(config, value), look: lookOf(config) },
  })
}

/** 校验五档仪表图形各自的几何结构与填充属性。 */
describe('五档几何各摆各的', () => {
  /** 校验每种形状挂载对应样式类并渲染图形内容。 */
  it.each(GAUGE_SHAPE_VALUES)('%s 档挂上自己的形状类且画得出东西', (shape) => {
    const wrapper = render({ shape })

    expect(wrapper.get('.gc-shape').classes()).toContain(`gc-shape--${shape}`)
    expect(wrapper.get('.gc-figure').element.children.length).toBeGreaterThan(0)
  })

  /** 校验弧形仪表渲染轨道与按百分比截断的填充路径。 */
  it('弧度盘画两条 path：底下那条恒在，填充那条按百分比截断', () => {
    const wrapper = render({ shape: 'arc' })

    expect(wrapper.get('.gc-arc__track').attributes('stroke-width')).toBe('9')
    expect(wrapper.get('.gc-arc__fill').attributes('stroke-dashoffset')).toBe(
      '58',
    )
    expect(wrapper.get('.gc-arc__fill').attributes('pathLength')).toBe('100')
  })

  /** 校验横向条与粗轨道按百分比设置填充宽度。 */
  it('横向条与粗轨道共用一条轨道，填充宽度就是那个百分比', () => {
    expect(
      render({ shape: 'linear' }).get('.gc-bar__fill').attributes('style'),
    ).toContain('width: 42%')
    expect(
      render({ shape: 'track' }).get('.gc-bar__fill').attributes('style'),
    ).toContain('width: 42%')
  })

  /** 校验储罐与温度计按百分比渲染液面高度与特征元素。 */
  it('储罐画液面与液面高光，温度计画管与球', () => {
    const tank = render({ shape: 'tank' })
    const thermo = render({ shape: 'thermometer' })

    expect(tank.get('.gc-tank__fill').attributes('style')).toContain(
      'height: 42%',
    )
    expect(tank.find('.gc-tank__surface').exists()).toBe(true)
    expect(thermo.get('.gc-thermo__fill').attributes('style')).toContain(
      'height: 42%',
    )
    expect(thermo.find('.gc-thermo__bulb').exists()).toBe(true)
  })
})

/** 校验空读数或零读数时不渲染填充元素。 */
describe('真实 0% 整条填充不渲染', () => {
  /** 校验各形状在无读数时不渲染填充节点。 */
  it.each(GAUGE_SHAPE_VALUES)('%s 档没有读数时一件填充都不出', (shape) => {
    const wrapper = render({ shape }, null)

    expect(wrapper.find('.gc-arc__fill').exists()).toBe(false)
    expect(wrapper.find('.gc-bar__fill').exists()).toBe(false)
    expect(wrapper.find('.gc-tank__fill').exists()).toBe(false)
    expect(wrapper.find('.gc-thermo__fill').exists()).toBe(false)
  })

  /** 校验读数为零时不渲染液面填充节点。 */
  it('读数正好是 0 也不留那一小截带辉光的色块', () => {
    expect(render({ shape: 'tank' }, 0).find('.gc-tank__fill').exists()).toBe(
      false,
    )
  })

  /** 校验无读数时背景表盘轨道与壳体仍正常渲染。 */
  it('表盘本身照画——底下的轨道、管与球不跟着消失', () => {
    expect(render({ shape: 'arc' }, null).find('.gc-arc__track').exists()).toBe(
      true,
    )
    expect(render({ shape: 'linear' }, null).find('.gc-bar').exists()).toBe(
      true,
    )
    expect(
      render({ shape: 'thermometer' }, null).find('.gc-thermo__bulb').exists(),
    ).toBe(true)
  })
})

/** 校验刻度、目标标记与胶囊文本仅在粗轨道模式下渲染。 */
describe('刻度、目标标记与 pill 只有粗轨道那一档摆', () => {
  const scale = { ticks: true, tickCount: 4 }

  /** 校验粗轨道模式渲染刻度与数值胶囊。 */
  it('粗轨道把刻度与 pill 都摆出来', () => {
    const wrapper = render({ shape: 'track', scale })

    expect(wrapper.findAll('.gc-tick')).toHaveLength(4)
    expect(wrapper.get('.gc-pill').text()).toBe('42kW (42.0%)')
  })

  /** 校验横向条模式不渲染刻度、胶囊与目标标记。 */
  it('横向条一件都不摆——那三件是粗轨道那一档的参数', () => {
    const wrapper = render({ shape: 'linear', scale, targetMark: true })

    expect(wrapper.find('.gc-ticks').exists()).toBe(false)
    expect(wrapper.find('.gc-pill').exists()).toBe(false)
    expect(wrapper.find('.gc-target').exists()).toBe(false)
  })

  /** 校验首末刻度与中间刻度采用不同水平对齐偏移。 */
  it('首末刻度换对齐基准，居中的那一半不会溢出卡片被裁掉', () => {
    const ticks = render({ shape: 'track', scale }).findAll('.gc-tick')

    expect(ticks[0]?.attributes('style')).toContain('translateX(0)')
    expect(ticks[3]?.attributes('style')).toContain('translateX(-100%)')
    expect(ticks[1]?.attributes('style')).toContain('translateX(-50%)')
  })

  /** 校验目标标记按归一化比例定位并显示标签。 */
  it('目标标记是一条虚线加上方一个标签，落点走量程归一', () => {
    const wrapper = mount(GaugeShape, {
      props: {
        view: viewOf({ targetMark: true }, 42, { target: 80 }),
        look: lookOf({ shape: 'track' }),
      },
    })

    expect(wrapper.get('.gc-target').attributes('style')).toContain('left: 80%')
    expect(wrapper.get('.gc-target__label').text()).toBe('计划80')
  })
})

/** 校验渐变填充定义生成与实例唯一性。 */
describe('渐变填充', () => {
  /** 校验纯色模式不生成线性渐变节点。 */
  it('纯色档不出 defs，弧的描边留给样式表', () => {
    const wrapper = render({ shape: 'arc', fillStyle: 'solid' })

    expect(wrapper.find('linearGradient').exists()).toBe(false)
    expect(wrapper.get('.gc-arc__fill').attributes('style')).toBeUndefined()
  })

  /** 校验渐变模式为弧形生成并引用渐变定义。 */
  it('渐变档给弧一份自己的色标，描边走内联样式而不是表示属性', () => {
    const wrapper = render({ shape: 'arc', fillStyle: 'gradient' })
    const id = wrapper.get('linearGradient').attributes('id')

    expect(wrapper.get('.gc-shape').classes()).toContain('gc-shape--grad')
    expect(wrapper.get('.gc-arc__fill').attributes('style')).toContain(
      `url(#${String(id)})`,
    )
  })

  /** 校验同屏多个渐变仪表使用互不冲突的标识。 */
  it('同一屏上的两个仪表拿到不同的色标 id', () => {
    const config = { shape: 'arc', fillStyle: 'gradient' }
    const props = { view: viewOf(config), look: lookOf(config) }
    const pair = mount(
      defineComponent({
        /** 渲染两个相邻渐变仪表以校验标识唯一性。 */
        setup() {
          return () => h('div', [h(GaugeShape, props), h(GaugeShape, props)])
        },
      }),
    )
    const ids = pair
      .findAll('linearGradient')
      .map((node) => node.attributes('id'))

    expect(ids).toHaveLength(2)
    expect(ids[0]).not.toBe(ids[1])
  })

  /** 校验条与罐的渐变模式挂载对应修饰类。 */
  it('条与罐的渐变走类名，不额外注入变量', () => {
    expect(
      render({ shape: 'tank', fillStyle: 'gradient' })
        .get('.gc-shape')
        .classes(),
    ).toContain('gc-shape--grad')
  })
})

/** 校验量程端点文本、居中插槽与取景裁剪行为。 */
describe('量程端点与居中读数', () => {
  /** 校验开启量程端点时渲染最小值与最大值标签。 */
  it('开了量程端点就在图形之外摆两个字，不参与居中', () => {
    const wrapper = render({ shape: 'arc', scale: { showRange: true } })

    expect(wrapper.get('.gc-range__min').text()).toBe('0')
    expect(wrapper.get('.gc-range__max').text()).toBe('100')
  })

  /** 校验关闭量程端点时不渲染端点容器。 */
  it('关着的时候整件不出', () => {
    expect(render({ shape: 'arc' }).find('.gc-range').exists()).toBe(false)
  })

  /** 校验居中容器仅在传入插槽内容时渲染。 */
  it('居中层只有真给了插槽内容才画，空着一层会白挡住整个图形', () => {
    const withSlot = mount(GaugeShape, {
      props: { view: viewOf(), look: lookOf({ shape: 'arc' }) },
      slots: { center: '<b class="probe">42</b>' },
    })

    expect(render({ shape: 'arc' }).find('.gc-center').exists()).toBe(false)
    expect(withSlot.get('.gc-center .probe').text()).toBe('42')
  })

  /** 校验弧形仪表居中层位于表盘容器内并按张角裁剪高度。 */
  it('弧的居中层钉在表盘盒里，取景按弧的实际范围裁剪', () => {
    const wrapper = mount(GaugeShape, {
      props: {
        view: viewOf(),
        look: lookOf({ shape: 'arc', geometry: { arcSpan: 200 } }),
      },
      slots: { center: '<b class="probe">42</b>' },
    })

    expect(wrapper.find('.gc-dial .gc-center .probe').exists()).toBe(true)
    const box = wrapper.get('svg.gc-arc').attributes('viewBox') ?? ''
    expect(Number(box.split(' ')[3])).toBeLessThan(100)
  })

  /** 校验指针模式下读数层定位在轴心下方。 */
  it('指针档的读数摆在轴心下方，不再按圆心居中', () => {
    const wrapper = mount(GaugeShape, {
      props: {
        view: viewOf(),
        look: lookOf({
          shape: 'arc',
          indicator: 'needle',
          geometry: { arcSpan: 200 },
        }),
      },
      slots: { center: '<b class="probe">42</b>' },
    })
    const style = wrapper.get('.gc-center').attributes('style') ?? ''

    expect(style).toContain('top:')
    expect(style).not.toContain('translateY')
  })
})

/** 校验满弧叠加指针指示器的渲染与角度变化。 */
describe('满弧 + 指针', () => {
  const NEEDLE = { shape: 'arc', indicator: 'needle' }

  /** 校验指针模式下整条弧完整着色而不做长度截断。 */
  it('整条弧上色，不带 dashoffset', () => {
    const wrapper = render(NEEDLE)
    const fill = wrapper.get('.gc-arc__fill')

    expect(fill.classes()).toContain('gc-arc__fill--full')
    expect(fill.attributes('stroke-dashoffset')).toBeUndefined()
  })

  /** 校验指针模式渲染针身与中心轴节点。 */
  it('画出指针与圆心轴', () => {
    const wrapper = render(NEEDLE)

    expect(wrapper.find('.gc-needle__blade').exists()).toBe(true)
    expect(wrapper.find('.gc-needle__hub').exists()).toBe(true)
  })

  /** 校验无读数时不渲染指针元素。 */
  it('读数取不到时一根指针都不画', () => {
    const wrapper = render(NEEDLE, null)

    expect(wrapper.find('.gc-needle').exists()).toBe(false)
  })

  /** 校验不同读数对应不同的指针路径。 */
  it('读数变了指针跟着转——两个读数的路径不一样', () => {
    const low = render(NEEDLE, 10).get('.gc-needle__blade').attributes('d')
    const high = render(NEEDLE, 90).get('.gc-needle__blade').attributes('d')

    expect(low).not.toBe(high)
  })

  /** 校验未配置指示器类型时默认采用填充模式。 */
  it('缺省仍是填充档：不配 indicator 时画的是按读数截断的那条', () => {
    const wrapper = render({ shape: 'arc' })

    expect(wrapper.get('.gc-arc__fill').classes()).not.toContain(
      'gc-arc__fill--full',
    )
    expect(wrapper.find('.gc-needle__blade').exists()).toBe(false)
  })

  /** 校验非弧形仪表忽略指针指示器配置。 */
  it('别的几何档配了指针也不画', () => {
    const wrapper = render({ shape: 'linear', indicator: 'needle' })

    expect(wrapper.find('.gc-needle__blade').exists()).toBe(false)
  })
})

/** 校验自定义色标排序、回落与全量程映射契约。 */
describe('自定义色标', () => {
  const STOPS = {
    shape: 'arc',
    fillStyle: 'stops',
    colorStops: [
      { at: 0, color: 'var(--state-danger)' },
      { at: 100, color: 'var(--accent-secondary)' },
    ],
  }

  /** 校验自定义色标数量、颜色与偏移量逐项输出。 */
  it('配几档就摆几个 stop，颜色逐个落到 stop-color 上', () => {
    const stops = render(STOPS).findAll('stop')

    expect(stops).toHaveLength(2)
    expect(stops[0]?.attributes('stop-color')).toBe('var(--state-danger)')
    expect(stops[0]?.attributes('offset')).toBe('0%')
    expect(stops[1]?.attributes('offset')).toBe('100%')
  })

  /** 校验乱序色标渲染前按位置升序排列。 */
  it('位置写倒了也按位置排好', () => {
    const stops = render({
      ...STOPS,
      colorStops: [
        { at: 90, color: 'var(--accent-secondary)' },
        { at: 10, color: 'var(--state-danger)' },
      ],
    }).findAll('stop')

    expect(stops.map((one) => one.attributes('offset'))).toEqual(['10%', '90%'])
  })

  /** 校验色标少于两档时回落默认色标节点。 */
  it('不足两档时退回样式表里那两个缺省 stop', () => {
    const stops = render({
      ...STOPS,
      colorStops: [{ at: 0, color: 'var(--state-danger)' }],
    }).findAll('stop')

    expect(stops.map((one) => one.attributes('stop-color'))).toEqual([
      undefined,
      undefined,
    ])
  })

  /** 校验纯色模式不生成任何色标节点。 */
  it('纯色档一个 stop 都不摆', () => {
    expect(
      render({ shape: 'arc', fillStyle: 'solid' }).findAll('stop'),
    ).toEqual([])
  })

  /** 校验其余四种仪表形状同样应用自定义色标渐变。 */
  it.each([
    ['linear', '.gc-bar__fill', '90deg'],
    ['track', '.gc-bar__fill', '90deg'],
    ['tank', '.gc-tank__fill', '0deg'],
    ['thermometer', '.gc-thermo__fill', '0deg'],
  ] as const)('%s 档同样消费自定义色标', (shape, selector, angle) => {
    const fill = render({ ...STOPS, shape }).get(selector)
    const style = fill.attributes('style') ?? ''

    expect(style).toContain(`linear-gradient(${angle}`)
    expect(style).toContain('var(--state-danger) 0%')
    expect(style).toContain('var(--accent-secondary) 100%')
  })

  const RANGE_STOPS = {
    fillStyle: 'stops',
    colorStops: [
      { at: 0, color: 'var(--state-danger)' },
      { at: 50, color: 'var(--state-warning)' },
      { at: 100, color: 'var(--state-success)' },
    ],
  }

  /** 校验横向色谱按全量程坐标缩放并计算当前位置颜色。 */
  it.each([
    [
      10,
      '1000% 100%',
      'color-mix(in srgb, var(--state-danger) 80%, var(--state-warning))',
    ],
    [50, '200% 100%', 'var(--state-warning)'],
    [
      90,
      '111.111% 100%',
      'color-mix(in srgb, var(--state-warning) 20%, var(--state-success))',
    ],
  ] as const)(
    '横向色谱在 %s%% 时仍按整量程坐标，并计算当前位置颜色',
    (value, size, current) => {
      const wrapper = render({ ...RANGE_STOPS, shape: 'linear' }, value)
      const style = wrapper.get('.gc-bar__fill').attributes('style') ?? ''

      expect(style).toContain(`background-size: ${size}`)
      expect(style).toContain(`--gc-current-stop: ${current}`)
    },
  )

  /** 校验竖向色谱按全量程坐标缩放并同步液面与球体颜色。 */
  it.each([
    [
      10,
      '100% 1000%',
      'color-mix(in srgb, var(--state-danger) 80%, var(--state-warning))',
    ],
    [50, '100% 200%', 'var(--state-warning)'],
    [
      90,
      '100% 111.111%',
      'color-mix(in srgb, var(--state-warning) 20%, var(--state-success))',
    ],
  ] as const)(
    '竖向色谱在 %s%% 时保持整量程坐标，液面与球体使用当前位置颜色',
    (value, size, current) => {
      const tank = render({ ...RANGE_STOPS, shape: 'tank' }, value)
      const thermo = render({ ...RANGE_STOPS, shape: 'thermometer' }, value)
      const fillStyle = tank.get('.gc-tank__fill').attributes('style') ?? ''
      const surfaceStyle =
        tank.get('.gc-tank__surface').attributes('style') ?? ''
      const bulbStyle = thermo.get('.gc-thermo__bulb').attributes('style') ?? ''

      expect(fillStyle).toContain(`background-size: ${size}`)
      expect(surfaceStyle).toContain(`--gc-current-stop: ${current}`)
      expect(bulbStyle).toContain(`--gc-current-stop: ${current}`)
    },
  )
})

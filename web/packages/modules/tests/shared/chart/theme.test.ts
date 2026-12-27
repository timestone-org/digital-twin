/**
 * @fileoverview 图表主题颜色读取、解析、透明度叠加、色阶生成与换肤重绘契约测试。
 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref, type Ref } from 'vue'

import {
  SERIES_VARS,
  divergingStops,
  readChartTheme,
  readChartThemeFromStyle,
  readCssVar,
  resolveColor,
  sequentialStops,
  seriesColor,
  useThemeRedraw,
  withAlpha,
  withColor,
  type ChartTheme,
} from '../../../src/shared/chart/theme'

/**
 * 构造仅覆盖指定字段的测试图表主题。
 * @param patch 需要覆盖的主题字段
 */
function theme(patch: Partial<ChartTheme> = {}): ChartTheme {
  return {
    palette: [],
    text: '',
    textMuted: '',
    axisLine: '',
    splitLine: '',
    accent: '',
    idle: '',
    tooltipBg: '',
    tooltipBorder: '',
    ...patch,
  }
}

afterEach(() => {
  document.body.removeAttribute('style')
})

/** 校验 CSS 自定义属性读取行为。 */
describe('readCssVar', () => {
  /** 验证能读取元素继承得到的 CSS 变量值。 */
  it('从元素级联读得到值', () => {
    const host = document.createElement('div')
    host.style.setProperty('--text-primary', 'rgb(1, 2, 3)')
    document.body.appendChild(host)

    expect(readCssVar(host, '--text-primary')).toBe('rgb(1, 2, 3)')

    host.remove()
  })

  /** 验证缺失的 CSS 变量返回空字符串。 */
  it('变量缺席时给空串，让消费方省掉这个键', () => {
    expect(readCssVar(document.createElement('div'), '--nope')).toBe('')
  })
})

/** 校验完整图表主题对象的读取行为。 */
describe('readChartTheme', () => {
  /** 验证色板顺序与 SERIES_VARS 定义顺序一致。 */
  it('色板按 SERIES_VARS 的顺序取', () => {
    const host = document.createElement('div')
    SERIES_VARS.forEach((name, index) => {
      host.style.setProperty(name, `c${index}`)
    })
    document.body.appendChild(host)

    expect(readChartTheme(host).palette).toEqual([
      'c0',
      'c1',
      'c2',
      'c3',
      'c4',
      'c5',
    ])

    host.remove()
  })

  /** 验证驾驶舱主题优先使用双主色且普通系列不含状态语义色。 */
  it('驾驶舱先用双主色，普通系列不占用告警与涨跌颜色', () => {
    const host = document.createElement('div')
    host.style.setProperty('--dashboard-chart-style', 'cockpit')
    host.style.setProperty('--accent-primary', '#22d3ee')
    host.style.setProperty('--accent-secondary', '#a78bfa')
    host.style.setProperty('--state-danger', 'red')
    host.style.setProperty('--state-warning', 'yellow')
    host.style.setProperty('--state-success', 'green')

    document.body.appendChild(host)
    const result = readChartTheme(host)
    host.remove()
    expect(result.palette.slice(0, 2)).toEqual(['#22d3ee', '#a78bfa'])
    expect(result.palette).not.toContain('red')
    expect(result.palette).not.toContain('yellow')
    expect(result.palette).not.toContain('green')
    expect(sequentialStops(result).at(-1)).toBe('#22d3ee')
    expect(divergingStops(result).at(-1)).toBe('#a78bfa')
  })

  /** 验证未定义任何变量时所有主题字段均返回空字符串。 */
  it('一个变量都没有时全给空串', () => {
    const host = document.createElement('div')

    expect(readChartTheme(host)).toEqual(
      theme({ palette: ['', '', '', '', '', ''] }),
    )
  })

  /** 验证读取完整图表主题仅执行单次 getComputedStyle 查询，空样式回退为空串主题。 */
  it('单次读取全部主题变量而非逐个触发样式计算', () => {
    const host = document.createElement('div')
    host.style.setProperty('--text-primary', '#112233')
    document.body.appendChild(host)
    const spy = vi.spyOn(window, 'getComputedStyle')
    try {
      const result = readChartTheme(host)
      expect(result.text).toBe('#112233')
      expect(spy).toHaveBeenCalledTimes(1)
      expect(readChartThemeFromStyle(null)).toEqual(
        theme({ palette: ['', '', '', '', '', ''] }),
      )
    } finally {
      spy.mockRestore()
      host.remove()
    }
  })
})

/** 校验系列索引到色板颜色的循环映射。 */
describe('seriesColor', () => {
  /** 验证系列索引超出长度时按色板循环取色。 */
  it('系列数超过色板时循环取用', () => {
    expect(seriesColor(['a', 'b'], 0)).toBe('a')
    expect(seriesColor(['a', 'b'], 3)).toBe('b')
  })

  /** 验证色板为空数组时返回空字符串。 */
  it('空色板给空串', () => {
    expect(seriesColor([], 0)).toBe('')
  })
})

/** 校验可选颜色属性对象的生成规则。 */
describe('withColor', () => {
  /** 验证非空颜色会生成包含 color 键的对象。 */
  it('有色才写 color 键', () => {
    expect(withColor('red')).toEqual({ color: 'red' })
  })

  /** 验证空颜色返回空对象以避免写入无效颜色值。 */
  it('空色给空对象——写 color:"" 会画成透明而不是回退默认色', () => {
    expect(withColor('')).toEqual({})
  })
})

/** 校验 CSS 变量表达式及字面量颜色的解析规则。 */
describe('resolveColor', () => {
  /** 验证 var() 与裸变量名均通过查询函数获取真实颜色。 */
  it('var(--x) 与裸 --x 均经 lookup 取实际色', () => {
    expect(resolveColor('var(--accent-primary)', () => 'red')).toBe('red')
    expect(resolveColor('--accent-primary', () => '#22d3ee')).toBe('#22d3ee')
    expect(resolveColor('--missing-token', () => '')).toBe('')
  })

  /** 验证查询结果为空时回落到 var() 中的兜底色。 */
  it('lookup 取不到时用 var 自带的兜底', () => {
    expect(resolveColor('var(--nope, blue)', () => '')).toBe('blue')
  })

  /** 验证查询结果与兜底值均缺失时返回空字符串。 */
  it('lookup 与兜底都空时给空串', () => {
    expect(resolveColor('var(--nope)', () => '')).toBe('')
  })

  /** 验证普通颜色字面量保持原样返回。 */
  it('普通色串原样返回', () => {
    expect(resolveColor('rgb(1, 2, 3)', () => 'red')).toBe('rgb(1, 2, 3)')
  })

  /** 验证空值输入返回空字符串。 */
  it('空值给空串', () => {
    expect(resolveColor(null, () => 'red')).toBe('')
  })
})

/** 校验为颜色叠加透明度的转换与边界行为。 */
describe('withAlpha', () => {
  /** 验证六位十六进制颜色可正确转为 rgba。 */
  it('#rrggbb 叠透明度', () => {
    expect(withAlpha('#0a141e', 0.5)).toBe('rgba(10, 20, 30, 0.5)')
  })

  /** 验证三位十六进制颜色会先展开后转换。 */
  it('#rgb 先展开再叠', () => {
    expect(withAlpha('#abc', 1)).toBe('rgba(170, 187, 204, 1)')
  })

  /** 验证 rgb 与 rgba 字符串均按新透明度重写。 */
  it('rgb() 与 rgba() 都认，透明度以新值为准', () => {
    expect(withAlpha('rgb(1, 2, 3)', 0.2)).toBe('rgba(1, 2, 3, 0.2)')
    expect(withAlpha('rgba(1, 2, 3, 0.9)', 0.2)).toBe('rgba(1, 2, 3, 0.2)')
  })

  /** 验证越界透明度会被钳制到 [0, 1] 区间。 */
  it('透明度钳到 [0,1]', () => {
    expect(withAlpha('#000000', 5)).toBe('rgba(0, 0, 0, 1)')
    expect(withAlpha('#000000', -1)).toBe('rgba(0, 0, 0, 0)')
  })

  /** 验证无法识别的颜色格式保持原样返回。 */
  it('解析不了的写法原样返回，不猜一个色出来', () => {
    expect(withAlpha('hsl(200 50% 50%)', 0.5)).toBe('hsl(200 50% 50%)')
    expect(withAlpha('', 0.5)).toBe('')
  })
})

/** 校验顺序色阶生成规则。 */
describe('sequentialStops', () => {
  /** 验证色板充足时按冷暖顺序排列色阶。 */
  it('按冷→暖重排色板', () => {
    const stops = sequentialStops(
      theme({ palette: ['p0', 'p1', 'p2', 'p3', 'p4', 'p5'] }),
    )

    expect(stops).toEqual(['p4', 'p0', 'p1', 'p2', 'p3'])
  })

  /** 验证色板不足时使用主色的透明渐变作为色阶。 */
  it('色板不够时退回主色的深浅渐变', () => {
    expect(sequentialStops(theme({ accent: '#000000' }))).toEqual([
      'rgba(0, 0, 0, 0.15)',
      'rgba(0, 0, 0, 0.55)',
      '#000000',
    ])
  })

  /** 验证色板与主色均缺失时返回空数组。 */
  it('连主色都没有时给空数组，交回 echarts 默认色阶', () => {
    expect(sequentialStops(theme())).toEqual([])
  })
})

/** 校验发散色阶生成规则。 */
describe('divergingStops', () => {
  /** 验证色板充足时取冷色、中性色与暖色三段。 */
  it('取「冷 - 中性 - 暖」三段', () => {
    const stops = divergingStops(
      theme({ palette: ['p0', 'p1', 'p2', 'p3'], idle: 'mid' }),
    )

    expect(stops).toEqual(['p0', 'mid', 'p3'])
  })

  /** 验证缺少 idle 色时中段回落到次要文字色。 */
  it('没有 idle 时中段退到次要文字色', () => {
    const stops = divergingStops(
      theme({ palette: ['p0', 'p1', 'p2', 'p3'], textMuted: 'muted' }),
    )

    expect(stops).toEqual(['p0', 'muted', 'p3'])
  })

  /** 验证色板不足时退回主色的透明渐变色阶。 */
  it('色板不够时退回主色的深浅渐变', () => {
    expect(divergingStops(theme({ accent: '#000000' }))).toEqual([
      'rgba(0, 0, 0, 0.15)',
      'rgba(0, 0, 0, 0.55)',
      '#000000',
    ])
  })
})

/**
 * 在测试组件中挂载 useThemeRedraw 以验证挂载与卸载生命周期。
 * @param redraw 主题变化后的重绘回调
 * @param remeasure 位置变化后的分辨率复查回调
 */
function mountRedraw(redraw: () => void, remeasure = vi.fn()) {
  const Host = defineComponent({
    /** 绑定根节点并注册主题重绘监听。 */
    setup() {
      const root: Ref<HTMLElement | null> = ref(null)
      useThemeRedraw(root, redraw, remeasure)
      return { root }
    },
    template: '<div ref="root" />',
  })
  return mount(Host, { attachTo: document.body })
}

/** 校验主题变更与位置变更时的重绘触发与卸载清理。 */
describe('useThemeRedraw', () => {
  /** 验证祖先样式变更后触发重绘回调。 */
  it('祖先换肤后重绘', async () => {
    const redraw = vi.fn()
    const wrapper = mountRedraw(redraw)

    document.body.style.color = 'red'
    await vi.waitFor(() => expect(redraw).toHaveBeenCalled())

    wrapper.unmount()
  })

  /** 验证同一帧内的多次样式变更合并为一次重绘。 */
  it('一帧内的连续变更只重绘一次', async () => {
    const redraw = vi.fn()
    const wrapper = mountRedraw(redraw)

    document.body.style.color = 'red'
    document.body.style.color = 'blue'
    await vi.waitFor(() => expect(redraw).toHaveBeenCalled())

    expect(redraw).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 验证仅位置变换变化时只调用分辨率复查而不触发重绘。 */
  it('位置变化只复查位图分辨率', async () => {
    const redraw = vi.fn()
    const remeasure = vi.fn()
    const wrapper = mountRedraw(redraw, remeasure)
    try {
      document.body.style.transform = 'translate(20px, 10px)'
      await vi.waitFor(() => expect(remeasure).toHaveBeenCalledTimes(1))
      expect(redraw).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  /** 验证组件卸载后不再响应后续样式变更。 */
  it('卸载后不再重绘——留着观察者就是一次泄漏', async () => {
    const gone = vi.fn()
    const alive = vi.fn()
    const unmounted = mountRedraw(gone)
    const kept = mountRedraw(alive)

    unmounted.unmount()
    document.body.style.color = 'red'
    await vi.waitFor(() => expect(alive).toHaveBeenCalled())

    expect(gone).not.toHaveBeenCalled()
    kept.unmount()
  })
})

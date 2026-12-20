/**
 * @fileoverview 验证仪表卡片组件的布局网格、四档状态、读数位置、标签规则与联动交互契约。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import Component from '../../../src/modules/gauge-card/Component.vue'
import {
  GAUGE_SLOT_KEY,
  gaugeFieldKey,
} from '../../../src/modules/gauge-card/gauges'
import manifest from '../../../src/modules/gauge-card/manifest'
import { configDefaults } from '../../../src/shared/config'

const DEFAULTS = configDefaults(manifest.configSchema) // 仪表卡片默认配置

/** 槽位元信息映射表。 */
type Slots = Record<string, ModuleSlotMeta>

/**
 * 挂载仪表卡片组件。
 * @param config 覆盖的模块配置
 * @param values 注入的读数袋
 * @param slots 槽位状态元信息
 */
function render(
  config: Record<string, unknown> = {},
  values: Record<string, unknown> = {},
  slots?: Slots,
) {
  return mount(Component, {
    props: {
      config: { ...DEFAULTS, ...config },
      values,
      ...(slots === undefined ? {} : { meta: { slots } }),
    },
  })
}

/** 挂载后的组件包装器类型。 */
type Rendered = ReturnType<typeof render>

/**
 * 构造按文档序排列的仪表读数注入对象。
 * @param values 各仪表的主读数值
 */
function readings(...values: unknown[]): Record<string, unknown> {
  return { [GAUGE_SLOT_KEY]: values.map((value) => ({ value })) }
}

/**
 * 读取所有匹配节点的文本列表。
 * @param wrapper 组件包装器
 * @param selector 目标选择器
 */
function texts(wrapper: Rendered, selector: string): string[] {
  return wrapper.findAll(selector).map((node) => node.text())
}

/**
 * 读取首个匹配节点的类名列表。
 * @param wrapper 组件包装器
 * @param selector 目标选择器
 */
function classesOf(wrapper: Rendered, selector: string): string[] {
  return wrapper.get(selector).classes()
}

// 示例仪表条目配置
const THREE = [
  { label: '进水温度', unit: '℃', precision: 1, min: 0, max: 80 },
  { label: '出水温度', unit: '℃', precision: 1, min: 0, max: 80 },
  { label: '流量', unit: 'm³/h', precision: 0, min: 0, max: 200 },
]

/** 校验仪表卡片标题、网格样式、空态与单元格变量下发。 */
describe('仪表卡片的骨架', () => {
  /** 校验标题留空时不渲染标题栏。 */
  it('标题交给共用面板，留空则整条标题栏不出', () => {
    const titled = render({ title: '一次侧运行' })

    expect(titled.find('.module-panel').exists()).toBe(true)
    expect(titled.text()).toContain('一次侧运行')
    expect(render().find('.module-title-bar').exists()).toBe(false)
  })

  /** 校验网格列模板、间距与内边距统一输出在根容器样式上。 */
  it('网格只由一处下发：列模板、仪表间距与整块内边距全在根的内联样式里', () => {
    const wrapper = render({
      items: THREE,
      layout: 'grid',
      columns: '3',
      gap: 12,
      padX: 14,
      padY: 4,
    })
    const style = wrapper.get('.gc-grid').attributes('style') ?? ''

    expect(style).toContain('grid-template-columns: repeat(3, minmax(0, 1fr))')
    expect(style).toContain('gap: 12px')
    expect(style).toContain('padding: 4px 14px')
  })

  /** 校验自动布局根据仪表数量切换单列与自适应网格。 */
  it('排布自动这一档要等仪表个数出来才判得了', () => {
    const one = render({ items: [THREE[0]] }).get('.gc-grid')
    const many = render({ items: THREE }).get('.gc-grid')

    expect(one.attributes('style')).toContain(
      'grid-template-columns: minmax(0, 1fr)',
    )
    expect(many.attributes('style')).toContain(
      'grid-template-columns: repeat(auto-fit, minmax(120px, 1fr))',
    )
  })

  /** 校验未配置仪表项时渲染空态提示。 */
  it('一个仪表都没配时给一句话，而不是一块空白', () => {
    const wrapper = render({ items: [] })

    expect(wrapper.find('.gc-grid').exists()).toBe(false)
    expect(wrapper.get('.gc-empty').text()).toBe('未配置仪表')
  })

  /** 校验全局外观档位类与样式变量下发至每个仪表单元。 */
  it('整块的档位类与变量逐个摊在仪表上，一个仪表能脱开容器单独挂载', () => {
    const wrapper = render(
      { items: THREE, shape: 'tank', fillStyle: 'gradient', valueGlow: 8 },
      readings(40, 50, 60),
    )
    const cell = wrapper.get('.gc-cell')

    expect(cell.classes()).toEqual(
      expect.arrayContaining([
        'gc--layout-grid',
        'gc--shape-tank',
        'gc--fill-gradient',
        'gc--read-center',
        'gc--unit-baseline',
      ]),
    )
    expect(cell.attributes('style')).toContain('--gc-value-glow: 8px')
  })

  /** 校验单个仪表固定颜色仅作用于自身单元。 */
  it('逐个仪表的固定颜色摊在它自己身上，不牵连同一块里的别人', () => {
    const wrapper = render(
      {
        items: [{ ...THREE[0], color: 'var(--state-danger)' }, THREE[1]],
      },
      readings(20, 30),
    )
    const cells = wrapper.findAll('.gc-cell')

    expect(cells[0]?.attributes('style')).toContain(
      '--gc-item-color: var(--state-danger)',
    )
    expect(cells[1]?.attributes('style')).not.toContain('--gc-item-color')
  })
})

/** 校验仪表项与读数按声明顺序一一对应渲染。 */
describe('仪表与配置项按文档序缝合', () => {
  /** 校验各仪表分别展示对应序号的读数与标签。 */
  it('第 N 个仪表读第 N 行注入的值', () => {
    const wrapper = render({ items: THREE }, readings(36.5, 41.2, 128))

    expect(texts(wrapper, '.gc-value')).toEqual(['36.5', '41.2', '128'])
    expect(texts(wrapper, '.gc-label')).toEqual([
      '进水温度',
      '出水温度',
      '流量',
    ])
  })

  /** 校验值加百分比模式下同时渲染单位与百分比。 */
  it('单位与量程百分比跟在读数之后，只有有值的那一档才画', () => {
    const wrapper = render({ items: [THREE[0]], readout: 'both' }, readings(40))

    expect(wrapper.get('.gc-unit').text()).toBe('℃')
    expect(wrapper.get('.gc-percent').text()).toBe('(50%)')
  })

  /** 校验隐藏读数且无名称时不渲染读数容器。 */
  it('读数不显示且没配名称时整组读数不渲染，图形不被一行空行高顶偏', () => {
    const wrapper = render(
      { items: [{ unit: '℃', min: 0, max: 80 }], readout: 'none' },
      readings(40),
    )

    expect(wrapper.find('.gc-readout').exists()).toBe(false)
    expect(wrapper.find('.gc-shape').exists()).toBe(true)
  })

  /** 校验隐藏读数但配置名称时保留名称标签。 */
  it('读数不显示但配了名称时，标签那一行照旧留着', () => {
    const wrapper = render({ items: [THREE[0]], readout: 'none' }, readings(40))

    expect(wrapper.get('.gc-readout').text()).toBe('进水温度')
    expect(wrapper.find('.gc-read').exists()).toBe(false)
  })
})

/** 校验各仪表独立呈现四档读取状态。 */
describe('逐个仪表的四档', () => {
  const ITEMS = [THREE[0], THREE[1]]

  /**
   * 按状态数组构造槽位元信息映射表。
   * @param states 各仪表的状态列表
   */
  function slotsOf(states: readonly ModuleSlotMeta['state'][]): Slots {
    const slots: Slots = {}
    states.forEach((state, index) => {
      slots[gaugeFieldKey(index, 'value')] = { state }
    })
    return slots
  }

  /** 校验单个仪表报错不影响其余仪表正常显示。 */
  it('坏掉一个不牵连另一个：一个显原因、另一个照常出数', () => {
    const wrapper = render(
      { items: ITEMS },
      { [GAUGE_SLOT_KEY]: [{}, { value: 44 }] },
      slotsOf(['error', 'ok']),
    )
    const values = wrapper.findAll('.gc-value')

    expect(values[0]?.classes()).toContain('gc-value--error')
    expect(values[0]?.text()).toBe('—')
    expect(values[1]?.classes()).not.toContain('gc-value--error')
    expect(values[1]?.text()).toBe('44')
  })

  /** 校验等待与未绑定状态使用不同修饰类区分。 */
  it('等首帧与没配来源是两个类，占位符是同一个字', () => {
    const wrapper = render(
      { items: ITEMS },
      { [GAUGE_SLOT_KEY]: [] },
      slotsOf(['pending']),
    )
    const values = wrapper.findAll('.gc-value')

    expect(values[0]?.classes()).toContain('gc-value--pending')
    expect(values[1]?.classes()).toContain('gc-value--unbound')
    expect(texts(wrapper, '.gc-value')).toEqual(['—', '—'])
  })

  /** 校验错误提示仅挂载在异常仪表读数上。 */
  it('没有值的那一句完整原因挂在读数的 title 上，有值时不留空提示', () => {
    const wrapper = render(
      { items: ITEMS },
      { [GAUGE_SLOT_KEY]: [{}, { value: 44 }] },
      {
        [gaugeFieldKey(0, 'value')]: {
          state: 'error',
          message: '点位已删除',
        },
        [gaugeFieldKey(1, 'value')]: { state: 'ok' },
      },
    )
    const values = wrapper.findAll('.gc-value')

    expect(values[0]?.attributes('title')).toBe('读取失败：点位已删除')
    expect(values[1]?.attributes('title')).toBeUndefined()
  })

  /** 校验异常状态下不渲染单位文本。 */
  it('单位只在有读数那一档画——「— ℃」看着像是有读数的', () => {
    const wrapper = render(
      { items: [THREE[0]] },
      { [GAUGE_SLOT_KEY]: [{}] },
      slotsOf(['error']),
    )

    expect(wrapper.find('.gc-unit').exists()).toBe(false)
  })
})

/** 校验读数在不同放置位置下的节点层级与顺序。 */
describe('读数三处的落点', () => {
  const ONE = [THREE[0]]

  /** 校验居中读数挂载于图形居中层内部。 */
  it('摆图形中央那一档塞进图形的居中层', () => {
    const wrapper = render({ items: ONE, readoutPlace: 'center' }, readings(40))

    expect(wrapper.find('.gc-center .gc-readout').exists()).toBe(true)
    expect(wrapper.findAll('.gc-readout')).toHaveLength(1)
  })

  /** 校验侧边与下方读数作为图形兄弟节点渲染。 */
  it('摆旁边与摆下方那两档是图形的兄弟节点，居中层整件不画', () => {
    for (const place of ['beside', 'below']) {
      const wrapper = render({ items: ONE, readoutPlace: place }, readings(40))

      expect(wrapper.find('.gc-center').exists()).toBe(false)
      expect(wrapper.find('.gc-cell > .gc-readout').exists()).toBe(true)
      expect(wrapper.get('.gc-cell').classes()).toContain(`gc--read-${place}`)
    }
  })

  /** 校验读数节点在文档顺序中始终位于图形之前。 */
  it('读数在 DOM 里恒排在图形之前，读屏先念数', () => {
    const wrapper = render({ items: ONE, readoutPlace: 'below' }, readings(40))
    const kids = wrapper.get('.gc-cell').element.children

    expect(kids[0]?.className).toContain('gc-readout')
    expect(kids[1]?.className).toContain('gc-shape')
  })
})

/** 校验标签位置类及值规则命中时的文案与闪烁样式。 */
describe('标签位置的类只在标签真渲染时才挂', () => {
  /** 校验配置名称时挂载对应标签位置类。 */
  it('配了名称就挂当前档位', () => {
    const wrapper = render(
      { items: [THREE[0]], labelPlace: 'left' },
      readings(40),
    )

    expect(classesOf(wrapper, '.gc-cell')).toContain('gc-cell--label-left')
  })

  /** 校验名称留空时不挂载标签位置类。 */
  it('名称留空就一个档位类都不挂，免得多出一列空位', () => {
    const wrapper = render(
      { items: [{ unit: '℃', min: 0, max: 80 }], labelPlace: 'left' },
      readings(40),
    )

    expect(
      classesOf(wrapper, '.gc-cell').filter((name) =>
        name.startsWith('gc-cell--label-'),
      ),
    ).toEqual([])
  })

  /** 校验命中规则时文案替换名称并应用命中类。 */
  it('命中规则的文案顶掉名称，颜色跟着填充色走', () => {
    const wrapper = render(
      {
        items: [THREE[0]],
        rules: [{ op: 'gt', value: 30, level: 'danger', label: '超温' }],
      },
      readings(40),
    )

    expect(wrapper.get('.gc-label').classes()).toContain('gc-label--hit')
    expect(wrapper.get('.gc-label').text()).toBe('超温')
  })

  /** 校验开启闪烁的命中规则为读数挂载闪烁类。 */
  it('命中带闪烁的规则时读数挂上闪烁类', () => {
    const wrapper = render(
      {
        items: [THREE[0]],
        rules: [{ op: 'gt', value: 30, level: 'danger', blink: true }],
      },
      readings(40),
    )

    expect(wrapper.get('.gc-value').classes()).toContain('gc-value--blink')
  })
})

/** 校验点击单个仪表时的联动事件派发与冒泡控制。 */
describe('点一个仪表上抛它的联动值', () => {
  /** 校验配置联动值的仪表点击后派发事件。 */
  it('配了联动值就上抛并吞掉冒泡', async () => {
    const wrapper = render(
      { items: [{ ...THREE[0], emitValue: 'ROOM-1' }] },
      readings(40),
    )
    const cell = wrapper.get('.gc-cell')

    expect(cell.classes()).toContain('gc-cell--pick')
    await cell.trigger('click')

    expect(wrapper.emitted('interaction')).toEqual([
      [{ event: 'click', value: 'ROOM-1' }],
    ])
  })

  /** 校验未配置联动值的仪表点击不派发事件。 */
  it('没配联动值就不上抛、也不吞冒泡，让整块可点兜底', async () => {
    const wrapper = render({ items: [THREE[0]] }, readings(40))
    const cell = wrapper.get('.gc-cell')

    expect(cell.classes()).not.toContain('gc-cell--pick')
    await cell.trigger('click')

    expect(wrapper.emitted('interaction')).toBeUndefined()
  })

  /** 校验仅在配置联动值时阻止点击事件冒泡。 */
  it('吞冒泡是有条件的：只有配了联动值的那一次才拦下来', () => {
    const withValue = render(
      { items: [{ ...THREE[0], emitValue: 'ROOM-1' }] },
      readings(40),
    )
    const without = render({ items: [THREE[0]] }, readings(40))
    const stopped: boolean[] = []

    for (const wrapper of [withValue, without]) {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true })
      let seen = false
      event.stopPropagation = (): void => {
        seen = true
      }
      wrapper.get('.gc-cell').element.dispatchEvent(event)
      stopped.push(seen)
    }

    expect(stopped).toEqual([true, false])
  })
})

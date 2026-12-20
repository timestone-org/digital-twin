/**
 * @fileoverview 验证 info-list 单行组件的网格段位布局、典型行结构、三列对齐、状态呈现与联动事件行为。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import InfoRow from '../../../src/modules/info-list/InfoRow.vue'
import {
  readListLook,
  type ListLook,
} from '../../../src/modules/info-list/look'
import type {
  BadgeView,
  MeterView,
} from '../../../src/modules/info-list/rowAlarm'
import type { ListRow } from '../../../src/modules/info-list/rows'
import type { ReadingView } from '../../../src/modules/info-list/rowValue'

// 隐藏状态的进度条占位数据
const NO_METER: MeterView = {
  show: false,
  label: '',
  text: '',
  fill: '',
  segments: null,
}
// 隐藏状态的徽章占位数据
const NO_BADGE: BadgeView = {
  kind: 'none',
  status: null,
  text: '',
  color: '',
  vars: {},
}

/**
 * 构造正常状态的读数视图数据。
 * @param text 读数展示文本
 * @param unit 可选单位文本
 */
function reading(text: string, unit = ''): ReadingView {
  return { state: 'ok', text, unit, reason: '' }
}

/**
 * 构造可见的进度条视图数据。
 * @param label 进度条前缀标签
 * @param text 百分比展示文本
 */
function bar(label: string, text: string): MeterView {
  return { show: true, label, text, fill: '40%', segments: null }
}

/**
 * 构造测试用的完整行视图模型。
 * @param over 需要覆盖的行属性
 */
function row(over: Partial<ListRow> = {}): ListRow {
  return {
    key: 'row-a',
    index: 0,
    numericValue: 1,
    label: '一号机组',
    group: '',
    tag: '',
    desc: '',
    time: '',
    icon: '',
    value: reading('12.3', 'kWh'),
    sub: reading('—'),
    subLabel: '',
    badge: NO_BADGE,
    meter: NO_METER,
    meter2: NO_METER,
    extras: [],
    alarmText: '',
    level: null,
    rank: -1,
    judgmentState: 'ok',
    blink: false,
    isAlarm: false,
    emitValue: '',
    vars: {},
    issue: null,
    ...over,
  }
}

/**
 * 根据配置生成行外观描述对象。
 * @param config 外观配置项
 */
function look(config: Record<string, unknown> = {}): ListLook {
  return readListLook(config)
}

/**
 * 挂载单行信息组件。
 * @param source 行视图模型
 * @param shape 行外观描述
 */
function render(source: ListRow, shape: ListLook) {
  return mount(InfoRow, { props: { row: source, look: shape } })
}

/** 行组件挂载包装器类型。 */
type Rendered = ReturnType<typeof render>

/**
 * 读取指定段位分组节点的行内样式字符串。
 * @param wrapper 组件挂载包装器
 * @param at 段位分组修饰名
 */
function place(wrapper: Rendered, at: string): string {
  return wrapper.get(`.il-group--${at}`).attributes('style') ?? ''
}

/**
 * 提取匹配选择器节点的文本列表。
 * @param wrapper 组件挂载包装器
 * @param selector CSS 选择器
 */
function texts(wrapper: Rendered, selector: string): string[] {
  return wrapper.findAll(selector).map((node) => node.text())
}

// 名称加主读数的单段默认布局配置
const LABEL_VALUE = [{ left: 'label', right: 'value' }]

/** 验证段位元素在网格中的行列落位规则。 */
describe('段位落格', () => {
  /** 验证左右分组落在同一网格行的对应列。 */
  it('左组落正文左列、右组落正文右列，同一段共用一条网格行', () => {
    const wrapper = render(row(), look({ rowLines: LABEL_VALUE }))

    expect(place(wrapper, 'left1')).toContain('grid-row: 1')
    expect(place(wrapper, 'right1')).toContain('grid-row: 1')
    expect(place(wrapper, 'left1')).toContain('grid-column: 1')
    expect(place(wrapper, 'right1')).toContain('grid-column: 2')
  })

  /** 验证前导列与尾列跨越全部正文段位行。 */
  it('前导列与两个尾列各占一列，且跨全部段', () => {
    const wrapper = render(
      row({ time: '09:30:00', alarmText: '出口温度越限' }),
      look({
        rowLines: [{ left: 'label' }, { left: 'alarmText' }],
        rowShape: { lead: 'icon', tail: 'value', tail2: 'time' },
      }),
    )

    expect(place(wrapper, 'lead')).toContain('grid-row: 1 / span 2')
    expect(place(wrapper, 'tail')).toContain('grid-row: 1 / span 2')
    expect(place(wrapper, 'tail2')).toContain('grid-row: 1 / span 2')
  })

  /** 验证缺失右组时不分配空列模板。 */
  it('没有右组时列模板里就没有那一列，空列会白白多出一道列间距', () => {
    const wrapper = render(
      row({
        alarmText: '出口温度越限',
        time: '09:30:00',
        badge: { ...NO_BADGE, kind: 'severity', text: '危急' },
      }),
      look({
        rowLines: [{ left: 'label' }, { left: 'alarmText' }],
        rowShape: { lead: 'badge', tail: 'value', tail2: 'time' },
        badge: { kind: 'severity', style: 'dot' },
      }),
    )

    expect(wrapper.get('.il-row').attributes('style')).toContain(
      'grid-template-columns: auto minmax(0, 1fr) auto auto',
    )
  })

  /** 验证无可见内容的段位不占用网格行。 */
  it('一件都画不出来的段不占网格行——中间空一段会多出一条空行与一道行间距', () => {
    const wrapper = render(
      row({ tag: '' }),
      look({
        rowLines: [{ left: 'label' }, { left: 'tag' }, { left: 'value' }],
      }),
    )

    expect(wrapper.findAll('.il-group')).toHaveLength(2)
    expect(place(wrapper, 'left2')).toContain('grid-row: 2')
  })
})

/** 验证典型业务卡片的行结构网格组合。 */
describe('四个参考模块的行结构', () => {
  /** 验证容器卡片双进度条与副读数的段位排布。 */
  it('容器卡：占比条与水温读数在第二段左右分列，液位条独占第三段', () => {
    const wrapper = render(
      row({
        sub: reading('45.2', '℃'),
        subLabel: '水温',
        meter: bar('占比', '68%'),
        meter2: bar('液位', '52%'),
      }),
      look({
        rowLines: [
          { left: 'label', right: 'value' },
          { left: 'meter', right: 'sub' },
          { left: 'meter2' },
        ],
      }),
    )

    expect(place(wrapper, 'left2')).toContain('grid-row: 2')
    expect(place(wrapper, 'right2')).toContain('grid-row: 2')
    expect(place(wrapper, 'left3')).toContain('grid-row: 3')
    expect(wrapper.get('.il-group--right2').text()).toContain('水温')
    expect(wrapper.findAll('.dt-meter')).toHaveLength(2)
  })

  /** 验证末端卡片行首标签、状态徽章与占比条的排布。 */
  it('末端卡：行首名称与分类标签同组、状态徽章在右，第二段是读数与占比条', () => {
    const wrapper = render(
      row({
        tag: '采暖',
        badge: { ...NO_BADGE, kind: 'device', status: 'running' },
        meter: bar('占比', '18%'),
      }),
      look({
        rowLines: [
          { left: 'label', left2: 'tag', right: 'badge' },
          { left: 'value', right: 'meter' },
        ],
      }),
    )

    expect(texts(wrapper, '.il-group--left1 > *')).toEqual(['一号机组', '采暖'])
    expect(wrapper.get('.il-group--right1').text()).toBe('运行')
    expect(wrapper.find('.il-group--right2 .dt-meter').exists()).toBe(true)
  })

  /** 验证告警行前导严重度、双行正文与双尾列排布。 */
  it('告警行：行首严重度词 + 名称与命中文案上下两行 + 右侧读数与时刻', () => {
    const wrapper = render(
      row({
        alarmText: '出口温度越限',
        time: '09:30:00',
        value: reading('86.4', '℃'),
        badge: {
          ...NO_BADGE,
          kind: 'severity',
          text: '危急',
          color: 'var(--state-danger)',
        },
      }),
      look({
        rowLines: [{ left: 'label' }, { left: 'alarmText' }],
        rowShape: { lead: 'badge', tail: 'value', tail2: 'time' },
        badge: { kind: 'severity', style: 'dot' },
      }),
    )

    expect(wrapper.get('.il-group--lead').text()).toBe('危急')
    expect(wrapper.get('.il-group--left1').text()).toBe('一号机组')
    expect(wrapper.get('.il-group--left2').text()).toBe('出口温度越限')
    expect(wrapper.get('.il-group--tail').text()).toBe('86.4℃')
    expect(wrapper.get('.il-group--tail2').text()).toBe('09:30:00')
  })

  /** 验证源卡片底部双列及独占一行的扩展指标排布。 */
  it('源卡：能效与占比条在同一段左右分列，扩展指标行独占一行并铺满正文列', () => {
    const wrapper = render(
      row({
        icon: '/oss/pump.png',
        tag: '余热',
        sub: reading('3.15'),
        subLabel: '能效',
        badge: { ...NO_BADGE, kind: 'device', status: 'running' },
        meter: bar('占比', '31%'),
        extras: [
          { key: '0:功率', label: '功率', text: '12', unit: 'kW' },
          { key: '1:温度', label: '温度', text: '55', unit: '℃' },
        ],
      }),
      look({
        rowLines: [
          { left: 'label' },
          { left: 'badge', left2: 'tag', right: 'value' },
          { left: 'sub', right: 'meter' },
        ],
        rowShape: { lead: 'icon', extras: true },
      }),
    )

    expect(place(wrapper, 'left3')).toContain('grid-row: 3')
    expect(place(wrapper, 'right3')).toContain('grid-row: 3')
    expect(place(wrapper, 'extras')).toContain('grid-row: 4')
    expect(place(wrapper, 'extras')).toContain('grid-column: 2 / 4')
    expect(texts(wrapper, '.il-text--extra')).toEqual(['功率12kW', '温度55℃'])
  })
})

/** 验证状态徽章与分类标签共存及徽章样式下发。 */
describe('两个徽章位', () => {
  /** 验证行首同时展示设备状态徽章与分类标签。 */
  it('状态徽章与分类标签同时挂在行首——单选枚举装不下两个', () => {
    const wrapper = render(
      row({
        tag: '余热',
        badge: { ...NO_BADGE, kind: 'device', status: 'standby' },
      }),
      look({ rowLines: [{ left: 'badge', left2: 'tag', right: 'value' }] }),
    )

    expect(wrapper.get('.dt-status-badge').text()).toBe('待机')
    expect(wrapper.get('.il-text--tag').text()).toBe('余热')
  })

  /** 验证徽章样式档位由整块外观统一决定。 */
  it('徽章样式档由整块给，逐枚徽章不各配一份', () => {
    const wrapper = render(
      row({ badge: { ...NO_BADGE, kind: 'rule', text: '待执行' } }),
      look({
        rowLines: [{ left: 'label', right: 'badge' }],
        badge: { kind: 'rule', style: 'solid' },
      }),
    )

    expect(wrapper.get('.il-badge').classes()).toContain('il-badge--solid')
  })
})

/** 验证前导列图标的图片渲染与圆点回退。 */
describe('前导列的图标', () => {
  /** 验证配置图标地址时渲染图片节点。 */
  it('有地址就画图', () => {
    const wrapper = render(
      row({ icon: '/oss/pump.png' }),
      look({ rowLines: LABEL_VALUE, rowShape: { lead: 'icon' } }),
    )

    expect(wrapper.get('img.il-icon').attributes('src')).toBe('/oss/pump.png')
  })

  /** 验证缺少图标地址时回退为圆点节点。 */
  it('取不到素材图时回退一个圆点，不出碎图图标', () => {
    const wrapper = render(
      row({ icon: '' }),
      look({ rowLines: LABEL_VALUE, rowShape: { lead: 'icon' } }),
    )

    expect(wrapper.find('img.il-icon').exists()).toBe(false)
    expect(wrapper.find('.il-icon-dot').exists()).toBe(true)
  })
})

/** 验证扩展指标行的显示开关与空数据省略。 */
describe('扩展指标行', () => {
  const extras = [{ key: '0:功率', label: '功率', text: '12', unit: 'kW' }]

  /** 验证关闭扩展指标开关时不渲染扩展行。 */
  it('开关关着时整行不画', () => {
    const wrapper = render(
      row({ extras }),
      look({ rowLines: LABEL_VALUE, rowShape: { extras: false } }),
    )

    expect(wrapper.find('.il-group--extras').exists()).toBe(false)
  })

  /** 验证无有效扩展指标数据时不渲染空行。 */
  it('开着但一格都取不到值时也不画，不摆一行空标签', () => {
    const wrapper = render(
      row({ extras: [] }),
      look({ rowLines: LABEL_VALUE, rowShape: { extras: true } }),
    )

    expect(wrapper.find('.il-group--extras').exists()).toBe(false)
  })
})

/** 验证行名称的截断与折行样式。 */
describe('行名的截断档', () => {
  /** 验证行名称独占一段时启用多行折行截断。 */
  it('独占一整段时折两行', () => {
    const wrapper = render(row(), look({ rowLines: [{ left: 'label' }] }))

    expect(wrapper.get('.il-text--label').classes()).toContain('il-text--clamp')
  })

  /** 验证行名称与其他元素同行时不启用多行折行类。 */
  it('与别的件同行时单行省略号', () => {
    const withRight = render(row(), look({ rowLines: LABEL_VALUE }))
    const withSecond = render(
      row({ tag: '余热' }),
      look({ rowLines: [{ left: 'label', left2: 'tag' }] }),
    )

    expect(withRight.get('.il-text--label').classes()).not.toContain(
      'il-text--clamp',
    )
    expect(withSecond.get('.il-text--label').classes()).not.toContain(
      'il-text--clamp',
    )
  })
})

/** 验证三列对齐布局模式的列落位与单位放置。 */
describe('三列对齐档', () => {
  const columns = { rowLayout: 'columns', unitPlace: 'column' }

  /** 验证名称、数值与单位分别落在前三列。 */
  it('名称 / 数值 / 单位各占一列，段位编排在这一档不生效', () => {
    const wrapper = render(
      row(),
      look({ ...columns, rowLines: [{ left: 'meter', right: 'badge' }] }),
    )

    expect(place(wrapper, 'col-name')).toContain('grid-column: 1')
    expect(place(wrapper, 'col-value')).toContain('grid-column: 2')
    expect(place(wrapper, 'col-unit')).toContain('grid-column: 3')
    expect(wrapper.find('.dt-meter').exists()).toBe(false)
  })

  /** 验证三列模式引用统一的列模板 CSS 变量。 */
  it('列宽写成变量，与表头共用同一份——拆成两处字符串就会错列', () => {
    const wrapper = render(row(), look(columns))

    expect(wrapper.get('.il-row').attributes('style')).toContain(
      'grid-template-columns: var(--il-cols-tpl',
    )
  })

  /** 验证单位紧随读数模式下不渲染独立单位列。 */
  it('单位不独占一列时跟着读数走，第三列整个不出', () => {
    const wrapper = render(row(), look({ rowLayout: 'columns' }))

    expect(wrapper.find('.il-group--col-unit').exists()).toBe(false)
    expect(wrapper.get('.il-group--col-value').text()).toBe('12.3kWh')
  })
})

/** 验证读数四种状态修饰类与提示信息挂载。 */
describe('读数的四档', () => {
  /** 验证四种读数状态分别挂载对应修饰类。 */
  it('四档各挂各的修饰类，占位符是同一个「—」', () => {
    const shape = look({ rowLines: LABEL_VALUE })
    for (const state of ['ok', 'pending', 'error', 'unbound'] as const) {
      const wrapper = render(
        row({ value: { state, text: '—', unit: '', reason: '取不到' } }),
        shape,
      )

      expect(wrapper.get('.il-text--value').classes()).toContain(
        `il-cell--${state}`,
      )
    }
  })

  /** 验证异常或无读数原因挂载到 title 属性。 */
  it('没有读数的那一句话挂在读数上，鼠标停上去才看得全', () => {
    const wrapper = render(
      row({
        value: {
          state: 'error',
          text: '—',
          unit: '',
          reason: '取不到：通道断开',
        },
      }),
      look({ rowLines: LABEL_VALUE }),
    )

    expect(wrapper.get('.il-text--value').attributes('title')).toBe(
      '取不到：通道断开',
    )
  })

  /** 验证正常读数不挂载 title 属性。 */
  it('有读数时不挂 title', () => {
    const wrapper = render(row(), look({ rowLines: LABEL_VALUE }))

    expect(wrapper.get('.il-text--value').attributes('title')).toBeUndefined()
  })
})

/** 验证行外壳修饰类、告警闪烁状态、变量注入与点击上抛。 */
describe('行的外壳与上抛', () => {
  /** 验证外观档位修饰类完整挂载到行节点。 */
  it('整块下发的档位类原样挂在行上，表头与行因此吃同一套档位', () => {
    const shape = look({
      rowShell: 'accent',
      dividerStyle: 'dashed',
      hover: 'lift',
    })
    const wrapper = render(row(), shape)

    for (const name of shape.classes) {
      expect(wrapper.get('.il-row').classes()).toContain(name)
    }
  })

  /** 验证告警与闪烁修饰类叠加在外壳类之上。 */
  it('告警态与闪烁是叠在外壳之上的修饰类，不是第六档外壳', () => {
    const wrapper = render(
      row({ isAlarm: true, blink: true }),
      look({ rowShell: 'accent' }),
    )

    const classes = wrapper.get('.il-row').classes()
    expect(classes).toContain('il-row--alarm')
    expect(classes).toContain('il-row--blink')
    expect(classes).toContain('il--shell-accent')
  })

  /** 验证逐行颜色变量原样注入行内样式。 */
  it('逐行的颜色变量原样注入', () => {
    const wrapper = render(
      row({ vars: { '--il-row-color': 'var(--state-danger)' } }),
      look({ rowLines: LABEL_VALUE }),
    )

    expect(wrapper.get('.il-row').attributes('style')).toContain(
      '--il-row-color: var(--state-danger)',
    )
  })

  /** 验证带联动值的行拦截点击冒泡并抛出 pick 事件。 */
  it('配了联动值的行吞冒泡，没配的放它上去让整块兜底', async () => {
    const spy = vi.fn()
    document.body.addEventListener('click', spy)

    const picked = mount(InfoRow, {
      attachTo: document.body,
      props: { row: row({ emitValue: 'unit-a' }), look: look() },
    })
    await picked.get('.il-row').trigger('click')
    expect(spy).not.toHaveBeenCalled()
    expect(picked.emitted('pick')).toEqual([['unit-a']])
    picked.unmount()

    const plain = mount(InfoRow, {
      attachTo: document.body,
      props: { row: row({ emitValue: '' }), look: look() },
    })
    await plain.get('.il-row').trigger('click')
    expect(spy).toHaveBeenCalledTimes(1)
    expect(plain.emitted('pick')).toBeUndefined()
    plain.unmount()

    document.body.removeEventListener('click', spy)
  })
})

/** 验证长描述段落与隐藏进度条占位。 */
describe('长描述与进度件', () => {
  /** 验证长描述内容渲染在独立段落中。 */
  it('长描述独占一段并强制折行', () => {
    const wrapper = render(
      row({ desc: '每周一 08:00 巡检一次' }),
      look({ rowLines: [{ left: 'label' }, { left: 'desc' }] }),
    )

    expect(wrapper.get('p.il-desc').text()).toBe('每周一 08:00 巡检一次')
  })

  /** 验证隐藏的进度条不产生任何 DOM 分组占位。 */
  it('不画的那一条进度件整件不占位', () => {
    const wrapper = render(
      row({ meter: NO_METER, meter2: NO_METER }),
      look({ rowLines: [{ left: 'meter', right: 'meter2' }] }),
    )

    expect(wrapper.findAll('.dt-meter')).toHaveLength(0)
    expect(wrapper.findAll('.il-group')).toHaveLength(0)
  })
})

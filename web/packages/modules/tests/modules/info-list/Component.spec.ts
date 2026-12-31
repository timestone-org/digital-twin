/**
 * @fileoverview 验证 info-list 组件的整体渲染、分组交互、空态提示、迟滞定时器生命周期与联动事件上抛。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import { DtTooltip } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

import Component from '../../../src/modules/info-list/Component.vue'
import manifest from '../../../src/modules/info-list/manifest'
import { LIST_SLOT_KEY } from '../../../src/modules/info-list/rows'
import { configDefaults } from '../../../src/shared/config'
import ScrollList from '../../../src/shared/ScrollList.vue'

const DEFAULTS = configDefaults(manifest.configSchema) // 清单缺省配置

/** 槽位元信息映射类型。 */
type Slots = Record<string, ModuleSlotMeta>

/**
 * 挂载信息列表组件。
 * @param config 覆盖默认值的配置项
 * @param values 注入的槽位数据
 * @param slots 可选的逐槽位状态元信息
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

/** 组件挂载包装器类型。 */
type Rendered = ReturnType<typeof render>

/**
 * 构造逐行主读数注入数据。
 * @param values 按行排列的主读数值
 */
function readings(...values: unknown[]): Record<string, unknown> {
  return { [LIST_SLOT_KEY]: values.map((value) => ({ value })) }
}

/**
 * 提取匹配选择器节点的文本列表。
 * @param wrapper 组件挂载包装器
 * @param selector CSS 选择器
 */
function texts(wrapper: Rendered, selector: string): string[] {
  return wrapper.findAll(selector).map((node) => node.text())
}

// 分组渲染测试用条目列表
const THREE_GROUPS = [
  { label: '一号罐', group: '蓄热' },
  { label: '二号罐', group: '蓄热' },
  { label: '冷罐', group: '蓄冷' },
]

/** 验证信息列表基础骨架与滚动属性传递。 */
describe('信息列表的骨架', () => {
  /** 验证面板外壳、档位类与样式变量落在列表根节点。 */
  it('标题交给共用面板，档位类与整块变量都落在列表根上', () => {
    const wrapper = render({ title: '末端能耗', valueSize: 20 })
    const list = wrapper.get('.il-list')

    expect(wrapper.find('.module-panel').exists()).toBe(true)
    expect(list.classes()).toContain('il--shell-divider')
    expect(list.attributes('style')).toContain('--il-value-size: 20px')
  })

  /** 验证传给滚动容器的条目数与实际渲染行数一致。 */
  it('滚动视口拿到的条目数就是真画出来的行数', async () => {
    const wrapper = render(
      { items: [{ label: '甲' }, { label: '乙' }, { label: '丙' }] },
      readings(1, 2, 3),
    )
    await nextTick()

    expect(wrapper.findAll('.il-row')).toHaveLength(3)
    expect(wrapper.getComponent(ScrollList).props()).toMatchObject({
      itemCount: 3,
      autoScroll: true,
      secondsPerItem: 3,
    })
  })

  /** 验证滚动开关与每项滚动秒数原样透传。 */
  it('滚动开关与每项秒数照原样往下传', () => {
    const wrapper = render({ autoScroll: false, scrollSpeed: 7 })

    expect(wrapper.getComponent(ScrollList).props()).toMatchObject({
      autoScroll: false,
      secondsPerItem: 7,
    })
  })

  /** 验证辅助槽错误时在对应行渲染提示标识与浮层文案。 */
  it('辅助槽取值失败时在对应行显示紧凑提示', () => {
    const wrapper = render({ items: [{ label: '甲' }] }, readings(1), {
      [`${LIST_SLOT_KEY}[0].value`]: { state: 'ok' },
      [`${LIST_SLOT_KEY}[0].status`]: {
        state: 'error',
        message: '状态点位断连',
      },
    })

    expect(wrapper.get('.il-status').text()).toBe('✕')
    expect(wrapper.findComponent(DtTooltip).props('content')).toContain(
      '状态点位断连',
    )
  })
})

/** 验证三列对齐模式下的表头显示与列模板共享。 */
describe('三列对齐档的表头', () => {
  /** 验证表头仅在三列布局下渲染。 */
  it('三列表头才出，段位编排档下一行都不画', () => {
    const stacked = render({ columnHeader: { show: true } })
    const columns = render({
      rowLayout: 'columns',
      columnHeader: { show: true, name: '名称', value: '当日', unit: '单位' },
    })

    expect(stacked.find('.il-head').exists()).toBe(false)
    expect(texts(columns, '.il-head__cell')).toEqual(['名称', '当日', '单位'])
  })

  /** 验证关闭表头开关后仅渲染数据行。 */
  it('表头关掉时只剩数据行', () => {
    const wrapper = render({
      rowLayout: 'columns',
      columnHeader: { show: false, name: '名称', value: '数值', unit: '单位' },
    })

    expect(wrapper.find('.il-head').exists()).toBe(false)
  })

  /** 验证表头与数据行共用列表根节点注入的列模板变量。 */
  it('列模板只有一份：整块注入变量，表头与数据行都引用它', async () => {
    const wrapper = render({ rowLayout: 'columns', unitSize: 12 }, readings(1))
    await nextTick()

    expect(wrapper.get('.il-list').attributes('style')).toContain(
      '--il-cols-tpl',
    )
    expect(wrapper.get('.il-row').attributes('style')).toContain(
      'grid-template-columns: var(--il-cols-tpl',
    )
  })
})

/** 验证无分组、组头分段与页签三种分组模式。 */
describe('分组的三档', () => {
  /** 验证不分组模式下不渲染组头和页签。 */
  it('不分组时一段到底，既没有组头也没有页签', async () => {
    const wrapper = render({ items: THREE_GROUPS }, readings(1, 2, 3))
    await nextTick()

    expect(wrapper.find('.il-section').exists()).toBe(false)
    expect(wrapper.find('.il-tabs').exists()).toBe(false)
    expect(wrapper.findAll('.il-row')).toHaveLength(3)
  })

  /** 验证组头模式按出现顺序分段并统计行数。 */
  it('组头档按出现序分段，组头带这一段的行数', async () => {
    const wrapper = render(
      { items: THREE_GROUPS, grouping: 'section' },
      readings(1, 2, 3),
    )
    await nextTick()

    expect(texts(wrapper, '.il-section__name')).toEqual(['蓄热', '蓄冷'])
    expect(texts(wrapper, '.il-section__count')).toEqual(['2', '1'])
  })

  /** 验证未填写分组名的行归入「其它」分段。 */
  it('没填分组的行落进「其它」段，不并进任何一个具名段', async () => {
    const wrapper = render(
      {
        items: [{ label: '甲', group: '蓄热' }, { label: '乙' }],
        grouping: 'section',
      },
      readings(1, 2),
    )
    await nextTick()

    expect(texts(wrapper, '.il-section__name')).toEqual(['蓄热', '其它'])
  })

  /** 验证页签计数使用全量在场行数。 */
  it('页签的计数用全量在场行，不是当前页的子集', async () => {
    const wrapper = render(
      { items: THREE_GROUPS, grouping: 'tabs' },
      readings(1, 2, 3),
    )
    await nextTick()

    expect(texts(wrapper, '.il-tab__name')).toEqual(['全部', '蓄热', '蓄冷'])
    expect(texts(wrapper, '.il-tab__count')).toEqual(['3', '2', '1'])
  })

  /** 验证未分组行仅出现在全部页签中。 */
  it('未分组行只出现在全部页，不生成含义不明的其它页签', async () => {
    const wrapper = render(
      {
        items: [{ label: '甲', group: '蓄热' }, { label: '乙' }],
        grouping: 'tabs',
      },
      readings(1, 2),
    )
    await nextTick()

    expect(texts(wrapper, '.il-tab__name')).toEqual(['全部', '蓄热'])
    expect(wrapper.findAll('.il-row')).toHaveLength(2)
  })

  /** 验证切换页签后仅展示目标组行且各页签计数保持不变。 */
  it('点一页只留那一页的行，页签自己的计数不跟着塌', async () => {
    const wrapper = render(
      { items: THREE_GROUPS, grouping: 'tabs' },
      readings(1, 2, 3),
    )
    await nextTick()
    await wrapper.findAll('.il-tab')[2]?.trigger('click')

    expect(wrapper.findAll('.il-row')).toHaveLength(1)
    expect(texts(wrapper, '.il-tab__count')).toEqual(['3', '2', '1'])
  })

  /** 验证页签具备语义角色及键盘回车和空格切换能力。 */
  it('页签是键盘可达的：有 role 与选中态，回车和空格都能切', async () => {
    const wrapper = render(
      { items: THREE_GROUPS, grouping: 'tabs' },
      readings(1, 2, 3),
    )
    await nextTick()
    const tabs = wrapper.findAll('.il-tab')

    expect(wrapper.get('.il-tabs').attributes('role')).toBe('tablist')
    expect(tabs[0]?.attributes('role')).toBe('tab')
    expect(tabs[0]?.attributes('aria-selected')).toBe('true')
    expect(tabs[0]?.attributes('tabindex')).toBe('0')

    await tabs[1]?.trigger('keydown.enter')
    expect(wrapper.findAll('.il-tab')[1]?.classes()).toContain('is-active')

    await tabs[0]?.trigger('keydown.space')
    expect(wrapper.findAll('.il-tab')[0]?.classes()).toContain('is-active')
  })

  /** 验证默认分组有效时定位对应页签，无效时回落全部。 */
  it('初始选中来自配置，指不到任何一页时看全部', async () => {
    const picked = render(
      { items: THREE_GROUPS, grouping: 'tabs', defaultGroup: '蓄冷' },
      readings(1, 2, 3),
    )
    const stray = render(
      { items: THREE_GROUPS, grouping: 'tabs', defaultGroup: '没有这一页' },
      readings(1, 2, 3),
    )
    await nextTick()

    expect(picked.findAll('.il-row')).toHaveLength(1)
    expect(stray.findAll('.il-row')).toHaveLength(3)
  })

  /** 验证页签栏位于滚动容器外部。 */
  it('页签条摆在滚动视口外面——真滚起来时槽里的内容会被复制一份', () => {
    const wrapper = render({ items: THREE_GROUPS, grouping: 'tabs' })

    expect(wrapper.getComponent(ScrollList).find('.il-tabs').exists()).toBe(
      false,
    )
  })
})

/** 验证列表空态与筛选保留行为。 */
describe('空态的三档', () => {
  /** 验证未配置任何条目时展示无行提示文案。 */
  it('一行都没配时说的是「去加一行」', () => {
    const wrapper = render({ items: [], noRowsText: '还没配点位' })

    expect(wrapper.get('.il-empty').text()).toBe('还没配点位')
    expect(wrapper.find('.dt-scrolllist').exists()).toBe(false)
  })

  /** 验证配置有行但全部被筛选过滤时展示平静文案。 */
  it('配了行但一条都没过筛选时说的是「平静」', async () => {
    const wrapper = render(
      { items: [{ label: '甲' }], rowFilter: 'alarm', calmText: '当前无告警' },
      readings(1),
      { [`${LIST_SLOT_KEY}[0].value`]: { state: 'ok' } },
    )
    await nextTick()

    expect(wrapper.get('.il-empty').text()).toBe('当前无告警')
  })

  /** 验证告警判据槽位异常时保留该行并展示错误提示。 */
  it('告警判据槽异常时保留该行，不误报为无活动告警', async () => {
    const wrapper = render(
      {
        items: [{ label: '甲' }],
        rowLines: [{ left: 'label', right: 'sub' }],
        subSource: 'aux',
        alarmOn: 'sub',
        rowFilter: 'alarm',
        rules: [{ op: 'gt', value: 80, level: 'danger' }],
      },
      { [LIST_SLOT_KEY]: [{ value: 10, aux: 99 }] },
      {
        [`${LIST_SLOT_KEY}[0].value`]: { state: 'ok' },
        [`${LIST_SLOT_KEY}[0].aux`]: {
          state: 'error',
          message: '副读数断连',
        },
      },
    )
    await nextTick()

    expect(wrapper.find('.il-empty').exists()).toBe(false)
    expect(wrapper.findAll('.il-row')).toHaveLength(1)
    expect(wrapper.get('.il-cell--error').text()).toBe('—')
    expect(wrapper.get('.il-status').attributes('aria-label')).toContain(
      '副读数断连',
    )
  })

  /** 验证告警筛选下保留异常及待定槽位行。 */
  it('筛选告警时保留取数异常行，不把旧值当作告警判据', async () => {
    const wrapper = render(
      { items: [{ label: '甲' }, { label: '乙' }], rowFilter: 'alarm' },
      {},
      {
        [`${LIST_SLOT_KEY}[0].value`]: { state: 'error', message: '断连' },
        [`${LIST_SLOT_KEY}[1].value`]: { state: 'pending' },
      },
    )
    await nextTick()

    expect(wrapper.find('.il-empty').exists()).toBe(false)
    expect(wrapper.findAll('.il-row')).toHaveLength(2)
    expect(wrapper.findAll('.il-cell--error')).toHaveLength(1)
    expect(wrapper.findAll('.il-cell--pending')).toHaveLength(1)
    expect(wrapper.findAll('.il-status')).toHaveLength(2)
  })

  /** 验证存在可展示行时不渲染空态提示。 */
  it('有行要画时空态那一句一个字都不出', async () => {
    const wrapper = render({ items: [{ label: '甲' }] }, readings(1))
    await nextTick()

    expect(wrapper.find('.il-empty').exists()).toBe(false)
  })
})

// 告警迟滞测试用超限规则配置
const OVER: Record<string, unknown> = {
  items: [{ label: '甲' }],
  rowFilter: 'alarm',
  rules: [{ op: 'gt', value: 80, level: 'danger', color: '', label: '超限' }],
}

/** 验证告警迟滞保留定时器的启动与清理。 */
describe('告警迟滞的定时器', () => {
  /** 仅启用超时与时钟假定时器。 */
  function freeze(): void {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  /** 验证告警清除后在迟滞时长内保留该行并在到期后移除。 */
  it('清除之后按迟滞时长多留一会儿，到期才自己走', async () => {
    freeze()
    const wrapper = render({ ...OVER, holdSeconds: 30 }, readings(90))
    await nextTick()
    expect(wrapper.findAll('.il-row')).toHaveLength(1)

    await wrapper.setProps({ values: readings(10) })
    await nextTick()
    expect(wrapper.findAll('.il-row')).toHaveLength(1)

    vi.advanceTimersByTime(31_000)
    await nextTick()

    expect(wrapper.findAll('.il-row')).toHaveLength(0)
  })

  /** 验证迟滞时长为 0 时告警清除即刻移除且不留定时器。 */
  it('迟滞关掉时清除即移除，也不留一个定时器', async () => {
    freeze()
    const wrapper = render({ ...OVER, holdSeconds: 0 }, readings(90))
    await nextTick()

    await wrapper.setProps({ values: readings(10) })
    await nextTick()

    expect(wrapper.findAll('.il-row')).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  /** 验证组件卸载时清理在飞的迟滞定时器。 */
  it('卸载时把在飞的那个定时器收回——大屏一开就是几天', async () => {
    freeze()
    const wrapper = render({ ...OVER, holdSeconds: 30 }, readings(90))
    await nextTick()
    await wrapper.setProps({ values: readings(10) })
    await nextTick()
    expect(vi.getTimerCount()).toBe(1)

    wrapper.unmount()

    expect(vi.getTimerCount()).toBe(0)
  })
})

/** 验证行点击联动事件的上抛与冒泡控制。 */
describe('整块的联动上抛', () => {
  /** 验证配置联动值的行拦截冒泡而未配置的行继续冒泡。 */
  it('配了联动值的行吞掉冒泡，没配的放它上去让整块兜底', async () => {
    const onBody = vi.fn()
    document.body.addEventListener('click', onBody)
    const wrapper = mount(Component, {
      attachTo: document.body,
      props: {
        config: {
          ...DEFAULTS,
          items: [{ label: '甲', emitValue: 'a' }, { label: '乙' }],
        },
        values: readings(1, 2),
      },
    })
    await nextTick()

    await wrapper.findAll('.il-row')[0]?.trigger('click')
    expect(wrapper.emitted('interaction')).toEqual([
      [{ event: 'click', value: 'a' }],
    ])
    expect(onBody).not.toHaveBeenCalled()

    await wrapper.findAll('.il-row')[1]?.trigger('click')
    expect(wrapper.emitted('interaction')).toHaveLength(1)
    expect(onBody).toHaveBeenCalledTimes(1)

    document.body.removeEventListener('click', onBody)
    wrapper.unmount()
  })
})

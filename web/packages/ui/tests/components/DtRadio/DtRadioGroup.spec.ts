/** @fileoverview DtRadioGroup 的渲染语义、焦点漫游、选项选择与方向键导航契约测试。 */
import type { DtRadioOption } from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DtRadioGroup from '../../../src/components/DtRadio/DtRadioGroup.vue'

const DAY: DtRadioOption = { value: 'day', label: '按天' } // 按天选项 fixture
const WEEK: DtRadioOption = { value: 'week', label: '按周' } // 按周选项 fixture
const MONTH: DtRadioOption = { value: 'month', label: '按月' } // 按月选项 fixture
const OPTIONS: DtRadioOption[] = [DAY, WEEK, MONTH] // 默认单选组选项列表

/** DtRadioGroup 组件属性类型。 */
type GroupProps = InstanceType<typeof DtRadioGroup>['$props']

/**
 * 挂载 DtRadioGroup 测试实例。
 * @param props 覆盖默认组件属性的配置
 */
function mountGroup(props: Partial<GroupProps> = {}) {
  return mount(DtRadioGroup, {
    props: { modelValue: 'day', options: OPTIONS, ...props },
    attachTo: document.body,
  })
}

/**
 * 读取单选组内各选项的 tabindex 值列表。
 * @param wrapper 组件挂载包装器
 */
function tabindexes(wrapper: ReturnType<typeof mountGroup>): string[] {
  return wrapper
    .findAll('[role="radio"]')
    .map((radio) => radio.attributes('tabindex') ?? '')
}

/** 验证 DtRadioGroup 的语义角色、选项渲染与无障碍属性。 */
describe('DtRadioGroup 渲染', () => {
  /** 验证容器具备 radiogroup 角色。 */
  it('以 role=radiogroup 承载语义', () => {
    const wrapper = mountGroup()
    expect(wrapper.find('[role="radiogroup"]').exists()).toBe(true)
    wrapper.unmount()
  })

  /** 验证每个选项渲染一个 radio 节点。 */
  it('每个选项渲染一个 radio', () => {
    const wrapper = mountGroup()
    expect(wrapper.findAll('[role="radio"]')).toHaveLength(3)
    wrapper.unmount()
  })

  /** 验证选中状态由 modelValue 决定。 */
  it('选中项由 modelValue 决定', () => {
    const wrapper = mountGroup({ modelValue: 'week' })
    const checked = wrapper
      .findAll('[role="radio"]')
      .map((radio) => radio.attributes('aria-checked'))
    expect(checked).toEqual(['false', 'true', 'false'])
    wrapper.unmount()
  })

  /** 验证空选项数组时不渲染任何 radio 节点。 */
  it('空选项列表不渲染任何 radio', () => {
    const wrapper = mountGroup({ options: [] })
    expect(wrapper.findAll('[role="radio"]')).toHaveLength(0)
    wrapper.unmount()
  })

  /** 验证 label 属性同步为单选组可访问名称。 */
  it('可见 label 同时成为整组的可访问名称', () => {
    const wrapper = mountGroup({ label: '统计周期' })
    expect(wrapper.find('[role="radiogroup"]').attributes('aria-label')).toBe(
      '统计周期',
    )
    wrapper.unmount()
  })

  /** 验证 ariaLabel 优先级高于 label。 */
  it('ariaLabel 优先于 label，供宿主自己画标题时用', () => {
    const wrapper = mountGroup({ label: '统计周期', ariaLabel: '周期' })
    expect(wrapper.find('[role="radiogroup"]').attributes('aria-label')).toBe(
      '周期',
    )
    wrapper.unmount()
  })

  /** 验证提示文案通过 aria-describedby 关联到单选组。 */
  it('hint 经 aria-describedby 关联到整组', () => {
    const wrapper = mountGroup({ hint: '按天最细' })
    const described = wrapper
      .find('[role="radiogroup"]')
      .attributes('aria-describedby')
    expect(wrapper.find(`#${described}`).text()).toBe('按天最细')
    wrapper.unmount()
  })

  /** 验证错误文案标记 aria-invalid 并使用 alert 角色。 */
  it('error 时标 aria-invalid 并用 role=alert 播报', () => {
    const wrapper = mountGroup({ error: '请选择周期' })
    expect(wrapper.find('[role="radiogroup"]').attributes('aria-invalid')).toBe(
      'true',
    )
    expect(wrapper.find('[role="alert"]').text()).toBe('请选择周期')
    wrapper.unmount()
  })

  /** 验证排列方向同步映射到修饰类名与 aria-orientation。 */
  it.each(['vertical', 'horizontal'] as const)(
    'orientation=%s 同时落到类与 aria-orientation',
    (orientation) => {
      const wrapper = mountGroup({ orientation })
      const group = wrapper.find('[role="radiogroup"]')
      expect(group.classes()).toContain(`dt-radio-group--${orientation}`)
      expect(group.attributes('aria-orientation')).toBe(orientation)
      wrapper.unmount()
    },
  )
})

/** 验证单选组内部的 roving tabindex 分配规则。 */
describe('DtRadioGroup roving tabindex', () => {
  /** 验证仅当前选中项位于 Tab 顺序中。 */
  it('只有选中项可 Tab 进入', () => {
    const wrapper = mountGroup({ modelValue: 'week' })
    expect(tabindexes(wrapper)).toEqual(['-1', '0', '-1'])
    wrapper.unmount()
  })

  /** 验证无选中项时首个可用项获得 tabindex=0。 */
  it('无选中时首个可用项接管 Tab 序', () => {
    const wrapper = mountGroup({ modelValue: '' })
    expect(tabindexes(wrapper)).toEqual(['0', '-1', '-1'])
    wrapper.unmount()
  })

  /** 验证无选中且首项禁用时顺延至首个可用项。 */
  it('无选中且首项禁用时，Tab 序落到第一个可用项', () => {
    const wrapper = mountGroup({
      modelValue: '',
      options: [{ ...DAY, disabled: true }, WEEK, MONTH],
    })
    expect(tabindexes(wrapper)).toEqual(['-1', '0', '-1'])
    wrapper.unmount()
  })

  /** 验证整组禁用时没有任何项可被 Tab 聚焦。 */
  it('整组禁用时没有任何项能 Tab 进入', () => {
    const wrapper = mountGroup({ disabled: true })
    expect(tabindexes(wrapper)).toEqual(['-1', '-1', '-1'])
    wrapper.unmount()
  })
})

/** 验证点击选项时的选择事件与禁用过滤。 */
describe('DtRadioGroup 选择', () => {
  /** 验证点击未选中项会发出对应 value。 */
  it('点击选项 emit 它的 value', async () => {
    const wrapper = mountGroup()
    await wrapper.findAll('[role="radio"]')[1]?.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([['week']])
    wrapper.unmount()
  })

  /** 验证点击当前已选中项不会重复发出更新事件。 */
  it('点击已选中的项不再 emit', async () => {
    const wrapper = mountGroup()
    await wrapper.findAll('[role="radio"]')[0]?.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证禁用单项不响应点击选择。 */
  it('禁用的单项点不动', async () => {
    const wrapper = mountGroup({
      options: [DAY, { ...WEEK, disabled: true }, MONTH],
    })
    await wrapper.findAll('[role="radio"]')[1]?.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证整组禁用时所有项均不响应点击选择。 */
  it('整组禁用时每一项都点不动', async () => {
    const wrapper = mountGroup({ disabled: true })
    await wrapper.findAll('[role="radio"]')[1]?.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })
})

/** 验证方向键导航、环绕、跳过禁用项与焦点跟随。 */
describe('DtRadioGroup 方向键', () => {
  /** 验证下或右方向键选中下一项。 */
  it.each(['ArrowDown', 'ArrowRight'])('%s 选中下一项', async (key) => {
    const wrapper = mountGroup()
    await wrapper.find('[role="radiogroup"]').trigger('keydown', { key })
    expect(wrapper.emitted('update:modelValue')).toEqual([['week']])
    wrapper.unmount()
  })

  /** 验证上或左方向键在首项处环绕到末项。 */
  it.each(['ArrowUp', 'ArrowLeft'])('%s 从首项环绕到末项', async (key) => {
    const wrapper = mountGroup()
    await wrapper.find('[role="radiogroup"]').trigger('keydown', { key })
    expect(wrapper.emitted('update:modelValue')).toEqual([['month']])
    wrapper.unmount()
  })

  /** 验证在末项按下方向键环绕回首项。 */
  it('末项按下行键环绕回首项', async () => {
    const wrapper = mountGroup({ modelValue: 'month' })
    await wrapper
      .find('[role="radiogroup"]')
      .trigger('keydown', { key: 'ArrowDown' })
    expect(wrapper.emitted('update:modelValue')).toEqual([['day']])
    wrapper.unmount()
  })

  /** 验证方向键导航自动跳过禁用项。 */
  it('跳过禁用项', async () => {
    const wrapper = mountGroup({
      options: [DAY, { ...WEEK, disabled: true }, MONTH],
    })
    await wrapper
      .find('[role="radiogroup"]')
      .trigger('keydown', { key: 'ArrowDown' })
    expect(wrapper.emitted('update:modelValue')).toEqual([['month']])
    wrapper.unmount()
  })

  /** 验证空选项组按下方向键不抛异常也不发事件。 */
  it('空选项组按方向键不抛错', async () => {
    const wrapper = mountGroup({ options: [] })
    await wrapper
      .find('[role="radiogroup"]')
      .trigger('keydown', { key: 'ArrowDown' })
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证整组禁用时按下方向键不发事件也不抛异常。 */
  it('全部禁用时方向键不 emit 也不抛错', async () => {
    const wrapper = mountGroup({ disabled: true })
    await wrapper
      .find('[role="radiogroup"]')
      .trigger('keydown', { key: 'ArrowDown' })
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证方向键切换选中后焦点同步移动到目标选项。 */
  it('选中后焦点跟到新的一项', async () => {
    const wrapper = mountGroup()
    await wrapper
      .find('[role="radiogroup"]')
      .trigger('keydown', { key: 'ArrowDown' })
    expect(document.activeElement).toBe(
      wrapper.findAll('[role="radio"]')[1]?.element,
    )
    wrapper.unmount()
  })

  /** 验证连续按方向键以当前焦点项作为移动起点。 */
  it('起点取当前焦点，而不是父组件尚未回写的 modelValue', async () => {
    const wrapper = mountGroup()
    const radios = wrapper.findAll('[role="radio"]')
    await wrapper
      .find('[role="radiogroup"]')
      .trigger('keydown', { key: 'ArrowDown' })
    await wrapper
      .find('[role="radiogroup"]')
      .trigger('keydown', { key: 'ArrowDown' })
    expect(wrapper.emitted('update:modelValue')).toEqual([['week'], ['month']])
    expect(document.activeElement).toBe(radios[2]?.element)
    wrapper.unmount()
  })

  /** 验证非方向键不触发选项切换。 */
  it('非方向键不拦截、不选择', async () => {
    const wrapper = mountGroup()
    await wrapper.find('[role="radiogroup"]').trigger('keydown', { key: 'Tab' })
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })
})

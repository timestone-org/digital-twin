/** @fileoverview StrokePassList 多遍描边列表组件单元测试，验证增删、线端折角、虚线、属性与排序契约。 */
import type { DtSelectOption } from '@dt/contracts'
import { TWIN_2D_STROKE_CAPS, TWIN_2D_STROKE_JOINS } from '@dt/twin2d'
import type { Twin2dStrokePass } from '@dt/twin2d'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import StrokePassList from '@/pages/Twin2dEditor/components/fields/StrokePassList.vue'

/**
 * 构造示例描边项。
 * @param over 覆盖默认字段的取值
 */
function pass(over: Partial<Twin2dStrokePass> = {}): Twin2dStrokePass {
  return {
    id: 'p1',
    width: 2,
    color: 'currentColor',
    dash: [],
    cap: 'butt',
    join: 'miter',
    opacity: 1,
    nonScaling: false,
    ...over,
  }
}

/**
 * 挂载 StrokePassList 测试实例。
 * @param rows 初始描边列表
 */
function mountList(rows: readonly Twin2dStrokePass[]) {
  return mount(StrokePassList, {
    props: { modelValue: rows, hint: '还没有描边' },
  })
}

/** StrokePassList 挂载封装类型。 */
type Wrapper = ReturnType<typeof mountList>

/**
 * 读取最近一次回写的描边列表。
 * @param wrapper 组件挂载封装
 */
function lastWrite(wrapper: Wrapper): readonly Twin2dStrokePass[] {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回描边表')
  return events[events.length - 1]?.[0] as readonly Twin2dStrokePass[]
}

/**
 * 按可见标签查找对应的下拉组件。
 * @param wrapper 组件挂载封装
 * @param label 下拉标签文本
 */
function selectBy(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === label)
  if (found === undefined) throw new Error(`没有标着「${label}」的下拉`)
  return found
}

/** 验证描边层的空态、新增与删除行为。 */
describe('增删', () => {
  /** 验证空列表渲染说明与新增按钮。 */
  it('空表时只给说明与新增键', () => {
    const wrapper = mountList([])

    expect(wrapper.text()).toContain('还没有描边')
    expect(wrapper.find('[data-test="stroke-add"]').exists()).toBe(true)
  })

  /** 验证新增描边追加至末尾并具备正数线宽与唯一 ID。 */
  it('新增一遍落在末尾且线宽是正数', async () => {
    const wrapper = mountList([pass()])

    await wrapper.find('[data-test="stroke-add"]').trigger('click')
    const rows = lastWrite(wrapper)

    expect(rows).toHaveLength(2)
    expect(rows[1]?.width).toBeGreaterThan(0)
    expect(rows[1]?.id).not.toBe('p1')
  })

  /** 验证删除操作仅移除目标描边层。 */
  it('删除只删被点名的那一遍', async () => {
    const wrapper = mountList([pass(), pass({ id: 'p2' })])

    await wrapper.find('[data-test="stroke-remove-p2"]').trigger('click')

    expect(lastWrite(wrapper).map((row) => row.id)).toEqual(['p1'])
  })
})

/** 验证线端与折角下拉选项与写回行为。 */
describe('线端与折角', () => {
  /** 验证线端下拉包含全部选项。 */
  it('线端三档一档不少', () => {
    const options: readonly DtSelectOption[] = selectBy(
      mountList([pass()]),
      '线端',
    ).props('options')

    expect(options.map((option) => option.value)).toEqual([
      ...TWIN_2D_STROKE_CAPS,
    ])
  })

  /** 验证折角下拉包含全部选项。 */
  it('折角三档一档不少', () => {
    const options: readonly DtSelectOption[] = selectBy(
      mountList([pass()]),
      '折角',
    ).props('options')

    expect(options.map((option) => option.value)).toEqual([
      ...TWIN_2D_STROKE_JOINS,
    ])
  })

  /** 验证选择线端选项触发回写。 */
  it('选一档写回那一档', () => {
    const wrapper = mountList([pass()])

    selectBy(wrapper, '线端').vm.$emit('update:modelValue', 'round')

    expect(lastWrite(wrapper)[0]?.cap).toBe('round')
  })

  /** 验证未知折角值不触发回写。 */
  it('认不出的档位不写回', () => {
    const wrapper = mountList([pass()])

    selectBy(wrapper, '折角').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})

/** 验证虚线数组解析、输入原文保留与失焦同步。 */
describe('虚线', () => {
  /** 验证支持以空白或逗号分隔虚线数值。 */
  it('空白与逗号都当分隔', async () => {
    const wrapper = mountList([pass()])

    await wrapper.find('[data-test="stroke-dash-p1"]').setValue('4 4')
    expect(lastWrite(wrapper)[0]?.dash).toEqual([4, 4])

    await wrapper.find('[data-test="stroke-dash-p1"]').setValue('6, 2')
    expect(lastWrite(wrapper)[0]?.dash).toEqual([6, 2])
  })

  /** 验证忽略非法字符与负数虚线段。 */
  it('认不出与负数的段逐个丢弃', async () => {
    const wrapper = mountList([pass()])

    await wrapper.find('[data-test="stroke-dash-p1"]').setValue('4 x -3 8')

    expect(lastWrite(wrapper)[0]?.dash).toEqual([4, 8])
  })

  /** 验证输入期间保留原始文本。 */
  it('框里留用户敲的原文', async () => {
    const wrapper = mountList([pass()])
    const box = wrapper.find('[data-test="stroke-dash-p1"]')

    await box.setValue('4 ')

    expect((box.element as HTMLInputElement).value).toBe('4 ')
  })

  /** 验证失焦时恢复为文档写法并触发 blur 事件。 */
  it('失焦时把框拨回文档里的写法并抛 blur', async () => {
    const wrapper = mountList([pass({ dash: [8, 4] })])
    const box = wrapper.find('[data-test="stroke-dash-p1"]')

    await wrapper.find('.flex').trigger('focusin')
    await box.setValue('4 x')
    await wrapper.find('.flex').trigger('focusout')

    expect(
      (wrapper.find('[data-test="stroke-dash-p1"]').element as HTMLInputElement)
        .value,
    ).toBe('8 4')
    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})

/** 验证描边宽度、不透明度、非缩放开关与颜色消毒。 */
describe('其余取值', () => {
  /** 验证线宽与不透明度独立写回。 */
  it('线宽与不透明度各写各的', async () => {
    const wrapper = mountList([pass()])

    await wrapper.find('[data-test="stroke-width-p1"]').setValue('3.5')
    expect(lastWrite(wrapper)[0]?.width).toBe(3.5)

    await wrapper.find('[data-test="stroke-opacity-p1"]').setValue('0.4')
    expect(lastWrite(wrapper)[0]?.opacity).toBe(0.4)
  })

  /** 验证线宽保持为正数。 */
  it('线宽不许落到 0', async () => {
    const wrapper = mountList([pass()])

    await wrapper.find('[data-test="stroke-width-p1"]').setValue('0')

    expect(lastWrite(wrapper)[0]?.width).toBeGreaterThan(0)
  })

  /** 验证切换不随舞台缩放开关触发回写。 */
  it('不随舞台缩放是一个开关', async () => {
    const wrapper = mountList([pass()])

    await wrapper
      .find('[data-test="stroke-nonscaling-p1"] input')
      .setValue(true)

    expect(lastWrite(wrapper)[0]?.nonScaling).toBe(true)
  })

  /** 验证非法描边颜色经消毒后回落。 */
  it('颜色经消毒，外链回落到取自身文字色', async () => {
    const wrapper = mountList([pass({ color: 'red' })])

    await wrapper
      .find('[data-test="stroke-row-p1"] .dt-color__text input')
      .setValue('url(a.png)')

    expect(lastWrite(wrapper)[0]?.color).toBe('currentColor')
  })
})

/** 验证描边层上下调序与边界禁用态。 */
describe('调序', () => {
  /** 验证上移与下移交换相邻描边顺序。 */
  it('上下各挪一格', async () => {
    const wrapper = mountList([pass(), pass({ id: 'p2' })])

    await wrapper.find('[data-test="stroke-up-p2"]').trigger('click')
    expect(lastWrite(wrapper).map((row) => row.id)).toEqual(['p2', 'p1'])

    await wrapper.find('[data-test="stroke-down-p1"]').trigger('click')
    expect(lastWrite(wrapper).map((row) => row.id)).toEqual(['p2', 'p1'])
  })

  /** 验证首层上移和末层下移按钮禁用。 */
  it('首遍上移与末遍下移都禁用', () => {
    const wrapper = mountList([pass(), pass({ id: 'p2' })])

    expect(
      wrapper.find('[data-test="stroke-up-p1"]').attributes('disabled'),
    ).toBeDefined()
    expect(
      wrapper.find('[data-test="stroke-down-p2"]').attributes('disabled'),
    ).toBeDefined()
  })
})

/** @fileoverview 箭头检查器的零向量提示、拾取状态、小数位开关与整份写回测试。 */
import { ALWAYS_VISIBLE, type TwinArrow } from '@dt/twin-config'
import {
  DtColorInput,
  DtInput,
  DtNumberInput,
  DtSegmented,
  DtSwitch,
} from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ArrowInspector from '@/pages/TwinEditor/components/inspector/ArrowInspector.vue'
import PositionField from '@/pages/TwinEditor/components/fields/PositionField.vue'
import VisibilityFields from '@/pages/TwinEditor/components/fields/VisibilityFields.vue'
import type { TwinFrameView } from '@/pages/TwinEditor/scripts/coordFrame'

// 默认模型原点坐标基准示例
const FRAME: TwinFrameView = { mode: 'model', origin: [0, 0, 0] }

/**
 * 构造测试用箭头配置对象。
 * @param over 箭头字段覆盖项
 */
function arrowOf(over: Partial<TwinArrow> = {}): TwinArrow {
  return {
    id: 'ar1',
    name: '进风',
    position: [0, 0, 0],
    direction: [0, 1, 0],
    length: 1,
    width: 1,
    labelText: '风量',
    prefix: '',
    unit: 'm³/h',
    decimals: null,
    color: '--accent-primary',
    visibility: ALWAYS_VISIBLE,
    ...over,
  }
}

/**
 * 挂载箭头检查器组件。
 * @param arrow 初始箭头配置
 * @param picking 是否处于拾取状态
 */
function mountInspector(arrow: TwinArrow, picking = false) {
  return mount(ArrowInspector, {
    props: {
      modelValue: arrow,
      frame: FRAME,
      picking,
      gizmoMode: 'translate' as const,
    },
  })
}

/** 箭头检查器测试挂载包装类型。 */
type Wrapper = ReturnType<typeof mountInspector>

/**
 * 读取首次写回的箭头配置。
 * @param wrapper 组件挂载包装
 */
function written(wrapper: Wrapper): TwinArrow {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.[0]) throw new Error('没有写回箭头')
  return events[0][0] as TwinArrow
}

/**
 * 查找位置拾取操作按钮。
 * @param wrapper 组件挂载包装
 */
function pickButton(wrapper: Wrapper) {
  const found = wrapper
    .findAll('button')
    .find((item) => item.text().includes('拾取'))
  if (!found) throw new Error('未找到拾取按钮')
  return found
}

/** 验证方向向量为零时的提示与不可变更新。 */
describe('零向量', () => {
  /** 验证零方向向量时展示提示文案。 */
  it('三个分量都是 0 时提示这样等于没配', () => {
    const wrapper = mountInspector(arrowOf({ direction: [0, 0, 0] }))

    expect(wrapper.text()).toContain('方向向量不能为零')
  })

  /** 验证非零方向向量时不展示零向量提示。 */
  it('有方向时不提示', () => {
    const wrapper = mountInspector(arrowOf())

    expect(wrapper.text()).not.toContain('方向向量不能为零')
  })

  /** 验证修改方向分量时返回新数组。 */
  it('改一个分量也整份换新数组', async () => {
    const arrow = arrowOf()
    const wrapper = mountInspector(arrow)
    const input = wrapper.findAll('input[aria-label="X"]')[1]
    if (!input) throw new Error('未找到方向向量的 X 格')
    await input.setValue('2')
    await input.trigger('change')

    const next = written(wrapper)
    expect(next.direction).toEqual([2, 1, 0])
    expect(arrow.direction).toEqual([0, 1, 0])
  })
})

/** 验证视口拾取位置与取消拾取事件。 */
describe('从视口拾取位置', () => {
  /** 验证未拾取态点击按钮触发请求拾取事件。 */
  it('未拾取时点一下请求拾取', async () => {
    const wrapper = mountInspector(arrowOf())
    expect(pickButton(wrapper).text()).toContain('从视口拾取')
    await pickButton(wrapper).trigger('click')

    expect(wrapper.emitted('requestPickPosition')).toHaveLength(1)
    expect(wrapper.emitted('cancelPick')).toBeUndefined()
  })

  /** 验证拾取态点击按钮触发取消拾取事件并显示指引。 */
  it('拾取中点一下是取消，并说清楚现在该做什么', async () => {
    const wrapper = mountInspector(arrowOf(), true)
    expect(wrapper.text()).toContain('点击三维视口')
    await pickButton(wrapper).trigger('click')

    expect(wrapper.emitted('cancelPick')).toHaveLength(1)
    expect(wrapper.emitted('requestPickPosition')).toBeUndefined()
  })
})

/** 验证小数位保留原值与开关写回 null。 */
describe('小数位的 null 档', () => {
  /** 验证未指定小数位时展示保留原始小数位说明。 */
  it('保留原始小数位时写明按原值上屏', () => {
    const wrapper = mountInspector(arrowOf())

    expect(wrapper.text()).toContain('保留原始小数位')
  })

  /** 验证关闭小数位开关时写回 null。 */
  it('关掉开关写回 null 而不是 0', async () => {
    const wrapper = mountInspector(arrowOf({ decimals: 1 }))
    const toggle = wrapper
      .findAllComponents(DtSwitch)
      .find((item) => item.props('ariaLabel') === '指定小数位')
    if (!toggle) throw new Error('未找到小数位开关')
    await toggle.setValue(false)

    expect(written(wrapper).decimals).toBeNull()
  })
})

/** 验证各表单控件的整份写回与事件契约。 */
describe('整份写回', () => {
  /** 验证修改标签文本不原地修改原对象。 */
  it('改标签文本不动原对象', async () => {
    const arrow = arrowOf()
    const wrapper = mountInspector(arrow)
    await wrapper.find('input[aria-label="标签固定文本"]').setValue('回风')

    expect(written(wrapper).labelText).toBe('回风')
    expect(arrow.labelText).toBe('风量')
  })

  /** 验证修改长度时保留其他字段。 */
  it('改长度不动其余字段', async () => {
    const wrapper = mountInspector(arrowOf())
    const input = wrapper.find('input[aria-label="长度"]')
    await input.setValue('4')
    await input.trigger('change')

    const next = written(wrapper)
    expect(next.length).toBe(4)
    expect(next.width).toBe(1)
    expect(next.unit).toBe('m³/h')
  })

  /** 验证各类字段变更与手柄模式切换均按契约发出事件。 */
  it('名称、位置、手柄模式、粗细/颜色/前缀/单位/小数位与显隐均按契约发出', () => {
    const wrapper = mountInspector(arrowOf({ decimals: 2 }))
    const inputs = wrapper.findAllComponents(DtInput)
    inputs[0]?.vm.$emit('update:modelValue', '新箭头')
    inputs[2]?.vm.$emit('update:modelValue', '~')
    inputs[3]?.vm.$emit('update:modelValue', 'L/s')

    wrapper.getComponent(PositionField).vm.$emit('update:modelValue', [1, 2, 3])
    const seg = wrapper.getComponent(DtSegmented)
    seg.vm.$emit('update:modelValue', 'rotate')
    seg.vm.$emit('update:modelValue', 'unknown')
    expect(wrapper.emitted('update:gizmoMode')).toEqual([['rotate']])

    const nums = wrapper.findAllComponents(DtNumberInput)
    nums[0]?.vm.$emit('update:modelValue', null)
    nums[1]?.vm.$emit('update:modelValue', 0.5)
    nums[1]?.vm.$emit('update:modelValue', null)
    nums[2]?.vm.$emit('update:modelValue', 3)
    nums[2]?.vm.$emit('update:modelValue', null)

    wrapper.getComponent(DtColorInput).vm.$emit('update:modelValue', '#ffaa00')
    wrapper
      .getComponent(VisibilityFields)
      .vm.$emit('update:modelValue', { ...ALWAYS_VISIBLE })

    expect((wrapper.emitted('update:modelValue') ?? []).length).toBe(11)
  })
})

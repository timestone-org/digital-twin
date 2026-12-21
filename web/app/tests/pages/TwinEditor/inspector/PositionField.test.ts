/**
 * @fileoverview 验证位置输入组件按基准原点显示读数、按世界坐标写回及提示文案契约。
 */
import type { Vec3 } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import PositionField from '@/pages/TwinEditor/components/fields/PositionField.vue'
import type { TwinFrameView } from '@/pages/TwinEditor/scripts/coordFrame'

const CENTER: TwinFrameView = { mode: 'center', origin: [10, 0, -30] } // 模型中心基准视图
const WORLD: TwinFrameView = { mode: 'model', origin: [0, 0, 0] } // 世界原点基准视图

/**
 * 挂载位置输入组件。
 * @param modelValue 初始世界坐标
 * @param frame 坐标基准视图
 */
function mountField(modelValue: Vec3, frame: TwinFrameView = CENTER) {
  return mount(PositionField, { props: { modelValue, frame } })
}

/** 位置输入组件包装器类型。 */
type Wrapper = ReturnType<typeof mountField>

/**
 * 按坐标轴名称查找输入框。
 * @param wrapper 组件包装器
 * @param axis 坐标轴标签
 */
function axisInput(wrapper: Wrapper, axis: string) {
  const found = wrapper.find(`input[aria-label="${axis}"]`)
  if (!found.exists()) throw new Error(`没有 ${axis} 输入框`)
  return found
}

/**
 * 读取三个坐标轴输入框当前显示值。
 * @param wrapper 组件包装器
 */
function shownValues(wrapper: Wrapper): string[] {
  return ['X', 'Y', 'Z'].map(
    (axis) => (axisInput(wrapper, axis).element as HTMLInputElement).value,
  )
}

/**
 * 读取最后一次写回的世界坐标。
 * @param wrapper 组件包装器
 */
function written(wrapper: Wrapper): Vec3 {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回位置')
  return events[events.length - 1]?.[0] as Vec3
}

/** 验证位置读数相对基准原点的计算契约。 */
describe('读数', () => {
  /** 验证显示值为世界坐标减去基准原点。 */
  it('显示的是世界坐标减基准原点', () => {
    const wrapper = mountField([12, 4, -25])

    expect(shownValues(wrapper)).toEqual(['2', '4', '5'])
  })

  /** 验证位于基准原点上的点显示为零向量。 */
  it('基准原点上的点显示成三个 0', () => {
    const wrapper = mountField([10, 0, -30])

    expect(shownValues(wrapper)).toEqual(['0', '0', '0'])
  })

  /** 验证原点与世界原点重合时读数等于世界坐标。 */
  it('原点就在世界原点上时读数即世界坐标', () => {
    const wrapper = mountField([12, 4, -25], WORLD)

    expect(shownValues(wrapper)).toEqual(['12', '4', '-25'])
  })

  /** 验证浮点尾数噪声在展示时收敛为简洁小数，不溢出输入框。 */
  it('浮点尾数噪声收敛到最多三位小数展示', () => {
    const wrapper = mountField(
      [-13.300000190734863, 14.600000381469728, 2.2799999713897705],
      WORLD,
    )

    expect(shownValues(wrapper)).toEqual(['-13.3', '14.6', '2.28'])
  })
})

/** 验证编辑位置读数时按世界坐标写回的契约。 */
describe('写回', () => {
  /** 验证输入基准读数会换算为世界坐标写回。 */
  it('填进去的是读数，写回的是世界坐标', async () => {
    const wrapper = mountField([12, 4, -25])

    await axisInput(wrapper, 'X').setValue('0')

    expect(written(wrapper)).toEqual([10, 4, -25])
  })

  /** 验证修改单轴时保留其余两轴的世界坐标。 */
  it('只改一个轴，另外两个轴的世界坐标原样带上', async () => {
    const wrapper = mountField([12, 4, -25])

    await axisInput(wrapper, 'Z').setValue('10')

    expect(written(wrapper)).toEqual([12, 4, -20])
  })

  /** 验证原点与世界原点重合时输入值原样写回。 */
  it('原点在世界原点上时填什么就存什么', async () => {
    const wrapper = mountField([0, 0, 0], WORLD)

    await axisInput(wrapper, 'Y').setValue('7')

    expect(written(wrapper)).toEqual([0, 7, 0])
  })
})

/** 验证基准原点偏移提示的显示条件与文案契约。 */
describe('提示', () => {
  /** 验证原点偏移时显示模型中心基准与原点坐标。 */
  it('原点不在世界原点上时把「0 在哪」和原点写出来', () => {
    const wrapper = mountField([12, 4, -25])

    expect(wrapper.text()).toContain('0 在模型中心')
    expect(wrapper.text()).toContain('10 / 0 / -30')
  })

  /** 验证模型原点模式下显示模型原点提示文案。 */
  it('模型原点那一档说的是模型原点', () => {
    const wrapper = mountField([1, 2, 3], { mode: 'model', origin: [4, 1, -2] })

    expect(wrapper.text()).toContain('0 在模型原点')
  })

  /** 验证原点位于世界原点时隐藏基准偏移提示。 */
  it('原点就在世界原点上时一行提示都不出', () => {
    const wrapper = mountField([1, 2, 3], WORLD)

    expect(wrapper.text()).not.toContain('0 在模型')
  })
})

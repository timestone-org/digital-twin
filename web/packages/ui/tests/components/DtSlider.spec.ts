/** @fileoverview 验证滑块组件的受控取值、轨道进度显示及无障碍外壳契约。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'

import DtSlider from '../../src/components/DtSlider/DtSlider.vue'

/** 滑块组件的属性类型。 */
type SliderProps = InstanceType<typeof DtSlider>['$props']

/**
 * 挂载带默认值的滑块组件。
 * @param props 覆盖的滑块属性。
 */
function mountSlider(props: Partial<SliderProps> = {}) {
  return mount(DtSlider, { props: { modelValue: 50, ...props } })
}

/**
 * 获取滑块输入元素的内联样式字符串。
 * @param wrapper 已挂载的滑块包装器。
 */
function trackBackground(wrapper: ReturnType<typeof mountSlider>): string {
  return wrapper.find('input').attributes('style') ?? ''
}

/** 校验滑块组件的取值绑定、范围配置与禁用保护。 */
describe('DtSlider 取值', () => {
  /** 验证滑块使用原生 range 输入控件。 */
  it('底子是原生 range，白拿键盘与读屏语义', () => {
    const wrapper = mountSlider()
    expect(wrapper.find('input').attributes('type')).toBe('range')
  })

  /** 验证输入值与受控属性同步。 */
  it('渲染受控值', () => {
    const wrapper = mountSlider({ modelValue: 30 })
    expect(wrapper.find('input').element.value).toBe('30')
  })

  /** 验证默认范围为 0 到 100 且步长为 1。 */
  it('缺省区间是 0–100 步长 1', () => {
    const input = mountSlider().find('input')
    expect(input.attributes('min')).toBe('0')
    expect(input.attributes('max')).toBe('100')
    expect(input.attributes('step')).toBe('1')
  })

  /** 验证自定义区间与步长同步到原生属性。 */
  it('range 逐项落到原生属性上', () => {
    const wrapper = mountSlider({
      modelValue: 1,
      range: { min: -5, max: 5, step: 0.5 },
    })
    const input = wrapper.find('input')
    expect(input.attributes('min')).toBe('-5')
    expect(input.attributes('max')).toBe('5')
    expect(input.attributes('step')).toBe('0.5')
  })

  /** 验证值变更事件输出数字类型。 */
  it('拖动时 emit 数字而不是字符串', async () => {
    const wrapper = mountSlider()
    await wrapper.find('input').setValue('75')
    expect(wrapper.emitted('update:modelValue')).toEqual([[75]])
  })

  /** 验证禁用态设置原生禁用属性。 */
  it('disabled 时原生禁用', () => {
    const wrapper = mountSlider({ disabled: true })
    expect(wrapper.find('input').attributes('disabled')).toBe('')
  })

  /** 验证禁用态下不派发值变更事件。 */
  it('⚠ disabled 时程序派发的 input 也不 emit', async () => {
    const wrapper = mountSlider({ disabled: true })
    wrapper.find('input').element.dispatchEvent(new Event('input'))
    await nextTick()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证外部未更新受控值时显示值恢复原值。 */
  it('⚠ 父组件拒绝回写时把拇指拉回 modelValue，不留在松手处', async () => {
    const wrapper = mountSlider({ modelValue: 50 })
    const input = wrapper.find('input')
    await input.setValue('90')
    await nextTick()
    expect(input.element.value).toBe('50')
  })

  /** 验证外部接受更新时保留新值。 */
  it('父组件接受回写时不去动 DOM', async () => {
    const wrapper = mountSlider({ modelValue: 50 })
    const input = wrapper.find('input')
    await input.setValue('90')
    await wrapper.setProps({ modelValue: 90 })
    await nextTick()
    expect(input.element.value).toBe('90')
  })
})

/** 校验滑块轨道填充比例与异常边界归一化。 */
describe('DtSlider 轨道着色', () => {
  /** 验证默认区间下填充比例按当前值计算。 */
  it('填充比例按当前值算', () => {
    expect(trackBackground(mountSlider({ modelValue: 25 }))).toContain('25%')
  })

  /** 验证自定义区间下填充比例按区间跨度计算。 */
  it('自定义区间下比例按区间换算', () => {
    const wrapper = mountSlider({ modelValue: 5, range: { min: 0, max: 20 } })
    expect(trackBackground(wrapper)).toContain('25%')
  })

  /** 验证低于下限的值按 0% 显示。 */
  it('值低于下限时按 0% 画，不出负数', () => {
    const wrapper = mountSlider({ modelValue: -10, range: { min: 0, max: 20 } })
    expect(trackBackground(wrapper)).toContain('0%')
  })

  /** 验证高于上限的值按 100% 显示。 */
  it('值高于上限时按 100% 画', () => {
    const wrapper = mountSlider({ modelValue: 99, range: { min: 0, max: 20 } })
    expect(trackBackground(wrapper)).toContain('100%')
  })

  /** 验证非有限值回退为 0% 填充比例。 */
  it.each([Number.NaN, Number.POSITIVE_INFINITY])(
    '⚠ 值为 %j 时回退 0%%，否则 NaN%% 会让整条渐变作废',
    (modelValue) => {
      const background = trackBackground(mountSlider({ modelValue }))
      expect(background).not.toContain('NaN')
      expect(background).toContain('0%')
    },
  )

  /** 验证无效零跨度区间回退为 0% 填充比例。 */
  it('⚠ 上下限倒置时回退 0%，不去算负跨度', () => {
    const wrapper = mountSlider({ modelValue: 5, range: { min: 20, max: 20 } })
    expect(trackBackground(wrapper)).toContain('0%')
  })

  /** 验证非有限上限值回退为 0% 填充比例。 */
  it('非有限的上限同样回退 0%', () => {
    const wrapper = mountSlider({
      modelValue: 5,
      range: { min: 0, max: Number.NaN },
    })
    expect(trackBackground(wrapper)).toContain('0%')
  })
})

/** 校验滑块数值读出、字段关联、错误提示与尺寸外观。 */
describe('DtSlider 读出与外壳', () => {
  /** 验证默认渲染当前数值读出。 */
  it('缺省显示数值读出', () => {
    expect(mountSlider({ modelValue: 42 }).find('output').text()).toBe('42')
  })

  /** 验证单位文本追加到读出值后。 */
  it('unit 拼在数值后面', () => {
    const wrapper = mountSlider({ modelValue: 42, unit: '%' })
    expect(wrapper.find('output').text()).toBe('42%')
  })

  /** 验证关闭数值显示选项时不渲染读出区域。 */
  it('showValue=false 时不渲染读出', () => {
    const wrapper = mountSlider({ showValue: false })
    expect(wrapper.find('output').exists()).toBe(false)
  })

  /** 验证标签与滑块控件建立关联。 */
  it('label 与滑块通过 id 关联', () => {
    const wrapper = mountSlider({ label: '透明度' })
    const id = wrapper.find('input').attributes('id')
    expect(wrapper.find('label').attributes('for')).toBe(id)
  })

  /** 验证提示信息与滑块控件建立描述关联。 */
  it('hint 经 aria-describedby 关联', () => {
    const wrapper = mountSlider({ hint: '0 到 100' })
    const described = wrapper.find('input').attributes('aria-describedby')
    expect(wrapper.find(`#${described}`).text()).toBe('0 到 100')
  })

  /** 验证错误状态标注无效语义并渲染提示内容。 */
  it('error 时标 aria-invalid 并用 role=alert 播报', () => {
    const wrapper = mountSlider({ error: '超出量程' })
    expect(wrapper.find('input').attributes('aria-invalid')).toBe('true')
    expect(wrapper.find('[role="alert"]').text()).toBe('超出量程')
  })

  /** 验证无可见标签时支持透传无障碍名称属性。 */
  it('无可见 label 时由 aria-label 经 $attrs 命名', () => {
    const wrapper = mount(DtSlider, {
      props: { modelValue: 1 },
      attrs: { 'aria-label': '透明度' },
    })
    expect(wrapper.find('input').attributes('aria-label')).toBe('透明度')
  })

  /** 验证尺寸选项映射为对应样式类。 */
  it.each(['sm', 'md', 'lg'] as const)('size=%s 落到档位类上', (size) => {
    const wrapper = mountSlider({ size })
    expect(wrapper.find('.dt-slider').classes()).toContain(`dt-slider--${size}`)
  })

  /** 验证禁用态添加禁用外观样式类。 */
  it('disabled 时加修饰类，供整块压暗', () => {
    const wrapper = mountSlider({ disabled: true })
    expect(wrapper.find('.dt-slider').classes()).toContain(
      'dt-slider--disabled',
    )
  })
})

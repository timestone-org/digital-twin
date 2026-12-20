/** @fileoverview 部件常态外观表单的透明度、染色与清除复位行为测试。 */
import { DEFAULT_PART_LOOK, type TwinPartLook } from '@dt/twin-config'
import { DtSlider } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import PartLookFields from '@/pages/TwinEditor/components/fields/PartLookFields.vue'

/**
 * 挂载部件常态外观配置组件。
 * @param over 外观配置覆盖项
 */
function mountFields(over: Partial<TwinPartLook> = {}) {
  return mount(PartLookFields, {
    props: { modelValue: { ...DEFAULT_PART_LOOK, ...over } },
  })
}

/** 部件常态外观测试挂载包装类型。 */
type Wrapper = ReturnType<typeof mountFields>

/**
 * 读取最近一次整份写回的外观配置。
 * @param wrapper 组件挂载包装
 */
function lastWrite(wrapper: Wrapper): TwinPartLook {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有整份写回外观')
  return events[events.length - 1]?.[0] as TwinPartLook
}

/**
 * 按标签名查找滑块组件。
 * @param wrapper 组件挂载包装
 * @param label 滑块标签文本
 */
function sliderByLabel(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAllComponents(DtSlider)
    .find((item) => item.props('label') === label)
  if (!found) throw new Error(`没有名为「${label}」的滑块`)
  return found
}

/** 验证不透明度滑块的独立显示与整份写回。 */
describe('不透明度', () => {
  /** 验证调整不透明度时保留其他外观字段。 */
  it('拖滑块整份写回，其余字段原样带走', async () => {
    const wrapper = mountFields({ color: '#00ff00' })

    sliderByLabel(wrapper, '不透明度').vm.$emit('update:modelValue', 0.4)
    await wrapper.vm.$nextTick()

    expect(lastWrite(wrapper)).toMatchObject({ opacity: 0.4, color: '#00ff00' })
  })

  /** 验证未配置颜色时仍展示不透明度滑块。 */
  it('没配颜色时也摆得出来：透明度与染色互不牵连', () => {
    expect(() => sliderByLabel(mountFields(), '不透明度')).not.toThrow()
  })
})

/** 验证颜色与染色浓度、自发光的联动显示与复位。 */
describe('颜色与它的两个附属项', () => {
  /** 验证未配置颜色时隐藏浓度和自发光并说明原因。 */
  it('没配颜色时不摆浓度与自发光，只说清为什么', () => {
    const wrapper = mountFields()

    expect(wrapper.findAllComponents(DtSlider)).toHaveLength(1)
    expect(wrapper.text()).toContain('常态色留空时保留模型原色')
  })

  /** 验证配置颜色后显示浓度与自发光滑块。 */
  it('配了颜色才摆出浓度与自发光', () => {
    const wrapper = mountFields({ color: '#123456' })

    expect(() => sliderByLabel(wrapper, '染色浓度')).not.toThrow()
    expect(() => sliderByLabel(wrapper, '自发光')).not.toThrow()
  })

  /** 验证清除颜色时同步复位浓度与自发光默认值。 */
  it('清除颜色时把浓度与自发光一并复位', async () => {
    const wrapper = mountFields({ color: '#123456', blend: 0, glow: 3 })

    const clear = wrapper
      .findAll('button')
      .find((item) => item.text().includes('恢复模型原色'))
    await clear?.trigger('click')

    expect(lastWrite(wrapper)).toEqual({
      opacity: 1,
      color: '',
      blend: DEFAULT_PART_LOOK.blend,
      glow: DEFAULT_PART_LOOK.glow,
    })
  })
})

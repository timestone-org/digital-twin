/** @fileoverview 图元公共基类属性编辑组件契约测试，覆盖尺寸、层级、变换、动效、指针与条件、摆位及失焦事件。 */
import { normalizePrims } from '@dt/twin2d'
import type { Twin2dPrim, Twin2dPrimBase } from '@dt/twin2d'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import PrimBaseFields from '@/pages/Twin2dEditor/components/inspector/prim/PrimBaseFields.vue'

/**
 * 构造用于测试的归一化图元数据。
 * @param over 覆盖默认字段的属性对象
 */
function prim(over: Readonly<Record<string, unknown>> = {}): Twin2dPrim {
  const one = normalizePrims([{ id: 'p1', kind: 'box', ...over }], 0)[0]
  if (one === undefined) throw new Error('样例图元没造出来')
  return one
}

/**
 * 挂载图元基类属性编辑组件。
 * @param modelValue 初始图元基类数据
 */
function mountFields(modelValue: Twin2dPrimBase = prim()) {
  return mount(PrimBaseFields, { props: { modelValue } })
}

/** 组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountFields>

/**
 * 获取组件最近一次向外写回的图元基类数据。
 * @param wrapper 组件挂载包装器
 */
function lastWrite(wrapper: Wrapper): Twin2dPrimBase {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回图元')
  return events[events.length - 1]?.[0] as Twin2dPrimBase
}

/**
 * 按 data-test 查找下拉选择器组件。
 * @param wrapper 组件挂载包装器
 * @param test 目标 data-test 标识
 */
function selectAt(wrapper: Wrapper, test: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((one) => one.attributes('data-test') === test)
  if (found === undefined) throw new Error(`没有 ${test} 这个下拉`)
  return found
}

/** 验证图元尺寸相关字段编辑契约。 */
describe('尺寸', () => {
  /** 验证宽高字段可独立写回。 */
  it('宽高各写各的', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="base-w"] input').setValue('120')

    expect(lastWrite(wrapper).size).toEqual({ w: 120, h: 'auto' })
  })

  /** 验证清空最大宽度会写回 null。 */
  it('最小宽与最大宽留空即不限', async () => {
    const wrapper = mountFields(prim({ maxWidth: 200 }))

    await wrapper.find('[data-test="base-max-w"] input').setValue('')

    expect(lastWrite(wrapper).maxWidth).toBeNull()
  })

  /** 验证最大宽度输入可写回百分比值。 */
  it('最大宽写得进去', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="base-max-w"] input').setValue('50%')

    expect(lastWrite(wrapper).maxWidth).toBe('50%')
  })
})

/** 验证层级、不透明度与显隐属性契约。 */
describe('层与不透明', () => {
  /** 验证层级数值支持正负值写回。 */
  it('层号可正可负', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="base-z"]').setValue('-2')

    expect(lastWrite(wrapper).z).toBe(-2)
  })

  /** 验证不透明度会被钳制在 0 到 1 之间。 */
  it('不透明度夹在 0 到 1', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="base-opacity"]').setValue('2')

    expect(lastWrite(wrapper).opacity).toBe(1)
  })

  /** 验证隐藏开关可切换并写回。 */
  it('藏起这一枝是一个开关', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="base-hidden"] input').setValue(true)

    expect(lastWrite(wrapper).hidden).toBe(true)
  })
})

/** 验证旋转、缩放、变换基点与保持正立属性契约。 */
describe('变换', () => {
  /** 验证旋转角度与缩放比例可独立写回。 */
  it('旋转与等比缩放各写各的', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="base-rotate"]').setValue('90')
    expect(lastWrite(wrapper).rotate).toBe(90)

    await wrapper.find('[data-test="base-scale"]').setValue('1.2')
    expect(lastWrite(wrapper).scale).toBe(1.2)
  })

  /** 验证等比缩放会被限制为正数。 */
  it('等比缩放夹在正数', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="base-scale"]').setValue('0')

    expect(lastWrite(wrapper).scale).toBeGreaterThan(0)
  })

  /** 验证非法外链变换基点会回落为居中值。 */
  it('变换基点经消毒，外链回落到居中', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="base-origin"]').setValue('url(a.png)')

    expect(lastWrite(wrapper).transformOrigin).toBe('50% 50%')
  })

  /** 验证变换基点失焦时会恢复为当前合法值。 */
  it('变换基点失焦时把框拨回文档里的值', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="base-origin"]').setValue('url(a.png)')
    await wrapper.find('[data-test="base-origin"]').trigger('focusout')

    const box = wrapper.find('[data-test="base-origin"]')
      .element as HTMLInputElement
    expect(box.value).toBe('50% 50%')
  })

  /** 验证保持正立开关可切换并写回。 */
  it('保持正立是一个开关', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="base-upright"] input').setValue(true)

    expect(lastWrite(wrapper).keepUpright).toBe(true)
  })
})

/** 验证动画与过渡属性编辑契约。 */
describe('动效', () => {
  /** 验证选择无动画时会写回 null。 */
  it('不动那一档写回的是空动画', () => {
    const wrapper = mountFields(prim({ anim: { kind: 'pulse' } }))

    selectAt(wrapper, 'base-anim').vm.$emit('update:modelValue', '')

    expect(lastWrite(wrapper).anim).toBeNull()
  })

  /** 验证切换动画类型时保留原有时长配置。 */
  it('换一档动画时时长跟着过去', () => {
    const wrapper = mountFields(
      prim({ anim: { kind: 'pulse', durationMs: 2400 } }),
    )

    selectAt(wrapper, 'base-anim').vm.$emit('update:modelValue', 'blink')

    expect(lastWrite(wrapper).anim).toEqual({
      kind: 'blink',
      durationMs: 2400,
    })
  })

  /** 验证未配置动画时隐藏时长输入框。 */
  it('没配动画时不摆时长格', () => {
    expect(mountFields().find('[data-test="base-anim-ms"]').exists()).toBe(
      false,
    )
  })

  /** 验证动画时长输入可正确写回。 */
  it('时长写得进去', async () => {
    const wrapper = mountFields(prim({ anim: { kind: 'pulse' } }))

    await wrapper.find('[data-test="base-anim-ms"]').setValue('600')

    expect(lastWrite(wrapper).anim?.durationMs).toBe(600)
  })

  /** 验证非法动画类型不触发写回。 */
  it('认不出的动画档位不写回', () => {
    const wrapper = mountFields()

    selectAt(wrapper, 'base-anim').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证过渡属性勾选可独立写回过渡配置。 */
  it('过渡那一格与动画分开两处', async () => {
    const wrapper = mountFields()

    await wrapper
      .find('[data-test="transition-prop-opacity"] input')
      .setValue(true)

    expect(lastWrite(wrapper).transition?.props).toEqual(['opacity'])
  })
})

/** 验证指针事件与显示条件配置契约。 */
describe('指针与条件', () => {
  /** 验证指针事件选项可正确写回。 */
  it('指针事件两档写回', () => {
    const wrapper = mountFields()

    selectAt(wrapper, 'base-pointer').vm.$emit('update:modelValue', 'none')

    expect(lastWrite(wrapper).pointerEvents).toBe('none')
  })

  /** 验证非法指针事件选项不触发写回。 */
  it('认不出的指针档位不写回', () => {
    const wrapper = mountFields()

    selectAt(wrapper, 'base-pointer').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证无显示条件时展示新增条件按钮。 */
  it('还没有条件时摆的是新增键', () => {
    const wrapper = mountFields()

    expect(wrapper.find('[data-test="cond-add"]').exists()).toBe(true)
  })

  /** 验证新增条件会写回图元的 when 字段。 */
  it('加一条条件写回图元的 when', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="cond-add"]').trigger('click')

    expect(lastWrite(wrapper).when).not.toBeNull()
  })
})

/** 验证摆位模式切换契约。 */
describe('摆位', () => {
  /** 验证切换摆位类型会写回图元的 at 字段。 */
  it('换一档摆位写回图元的 at', () => {
    const wrapper = mountFields()

    selectAt(wrapper, 'placement-kind').vm.$emit('update:modelValue', 'anchor')

    expect(lastWrite(wrapper).at.kind).toBe('anchor')
  })
})

/** 验证编辑失焦事件的透传契约。 */
describe('合并撤销的出口', () => {
  /** 验证输入项失焦会向外发出一次 blur 事件。 */
  it('失焦转出一次 blur', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="base-z"]').trigger('focusout')

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})

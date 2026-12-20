/**
 * @fileoverview 验证禁用属性自动继承的表单控件将 class 与 style 派发到外壳，
 * 其余原生属性透传至内部表单元素。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { Component } from 'vue'

import DtDateTimeInput from '../../src/components/DtDateTimeInput/DtDateTimeInput.vue'
import DtInput from '../../src/components/DtInput/DtInput.vue'
import DtNumberInput from '../../src/components/DtNumberInput/DtNumberInput.vue'
import DtSlider from '../../src/components/DtSlider/DtSlider.vue'
import DtTextarea from '../../src/components/DtTextarea/DtTextarea.vue'

// 参与透传属性契约验证的控件用例配置
const CASES: readonly {
  name: string
  component: Component
  props: Record<string, unknown>
  nativeSelector: string
}[] = [
  {
    name: 'DtInput',
    component: DtInput,
    props: { modelValue: '' },
    nativeSelector: 'input',
  },
  {
    name: 'DtNumberInput',
    component: DtNumberInput,
    props: { modelValue: 1 },
    nativeSelector: 'input',
  },
  {
    name: 'DtTextarea',
    component: DtTextarea,
    props: { modelValue: '' },
    nativeSelector: 'textarea',
  },
  {
    name: 'DtDateTimeInput',
    component: DtDateTimeInput,
    props: { modelValue: null },
    nativeSelector: 'input',
  },
  {
    name: 'DtSlider',
    component: DtSlider,
    props: { modelValue: 1 },
    nativeSelector: 'input',
  },
]

/** 验证各控件的透传属性分派规则。 */
describe.each(CASES)('$name 的透传属性分派', (item) => {
  /** 验证 class 属性应用在组件外壳而非内部原生元素。 */
  it('class 落在外壳上，不落到原生元素上', () => {
    const wrapper = mount(item.component, {
      props: item.props,
      attrs: { class: 'probe-cls' },
    })

    expect(wrapper.classes()).toContain('probe-cls')
    expect(wrapper.get(item.nativeSelector).classes()).not.toContain(
      'probe-cls',
    )
  })

  /** 验证 style 属性应用在组件外壳上。 */
  it('style 落在外壳上', () => {
    const wrapper = mount(item.component, {
      props: item.props,
      attrs: { style: 'width: 72px' },
    })

    expect(wrapper.attributes('style')).toContain('72px')
  })

  /** 验证其他原生属性透传至内部原生元素。 */
  it('其余原生属性照旧落到原生元素上', () => {
    const wrapper = mount(item.component, {
      props: item.props,
      attrs: { class: 'probe-cls', 'data-test': 'probe' },
    })

    expect(wrapper.get(item.nativeSelector).attributes('data-test')).toBe(
      'probe',
    )
  })
})

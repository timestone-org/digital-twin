/**
 * @fileoverview 空调开机组合比较范围控件：≤6 台一键全比、>6 台复选上限 6 台与复位。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ComparisonRange from '@/pages/Hvac/ModelDetail/components/ComparisonRange.vue'

/** 空调开机组合比较范围控件相关测试。 */
describe('ComparisonRange', () => {
  /** 验证六台及以内支持一键比较全部组合及复位仅看服务组合。 */
  it('6 台及以内展示一键比较全部组合，已激活时允许切回仅看服务组合', async () => {
    const wrapper = mount(ComparisonRange, {
      props: { serials: ['K01', 'K02', 'K03'], active: [], busy: false },
    })
    const compareAll = wrapper.find('button')
    expect(compareAll.text()).toContain('比较全部 7 种开机组合')
    await compareAll.trigger('click')
    expect(wrapper.emitted('compare')?.[0]).toEqual([['K01', 'K02', 'K03']])

    await wrapper.setProps({ active: ['K01', 'K02'] })
    const resetBtn = wrapper
      .findAll('button')
      .find((btn) => btn.text().includes('仅看服务组合'))
    expect(resetBtn).toBeDefined()
    await resetBtn?.trigger('click')
    expect(wrapper.emitted('compare')?.[1]).toEqual([[]])
  })

  /** 验证超过六台时支持勾选取消并在满六台后禁用其余项。 */
  it('超过 6 台时允许勾选和取消勾选，选满 6 台后禁用其余项并提交所选组合', async () => {
    const serials = ['K01', 'K02', 'K03', 'K04', 'K05', 'K06', 'K07']
    const wrapper = mount(ComparisonRange, {
      props: { serials, active: [], busy: false },
    })
    const inputs = wrapper.findAll('input[type="checkbox"]')
    expect(inputs).toHaveLength(7)

    for (let index = 0; index < 6; index += 1) {
      await inputs[index]?.setValue(true)
    }
    expect((inputs[6]?.element as HTMLInputElement).disabled).toBe(true)

    await inputs[0]?.setValue(false)
    expect((inputs[6]?.element as HTMLInputElement).disabled).toBe(false)

    const submit = wrapper
      .findAll('button')
      .find((btn) => btn.text().includes('比较所选组合'))
    await submit?.trigger('click')
    expect(wrapper.emitted('compare')?.[0]).toEqual([
      ['K02', 'K03', 'K04', 'K05', 'K06'],
    ])
  })
})

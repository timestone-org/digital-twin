/** @fileoverview 验证类目组合图把当前画布配置、读数与柔化效果交给图表宿主。 */
import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import CategoryChart from '../../../src/modules/category-combo-chart/Component.vue'
import { useEChart } from '../../../src/shared/chart/useEChart'

vi.mock('../../../src/shared/chart/useEChart', () => ({ useEChart: vi.fn() }))

/** 验证配置更新后的系列重读与柔化样式边界。 */
it('配置更新后重读系列，未设置柔化时保留清晰边缘', async () => {
  const wrapper = mount(CategoryChart, { props: { config: {}, values: {} } })
  try {
    const host = vi.mocked(useEChart).mock.calls.at(-1)?.[0]
    if (!host) throw new Error('类目图没有安装图表宿主')
    const element = wrapper.get<HTMLElement>('.category-chart').element
    expect(host.chartRef.value).toBe(element)
    expect(element.style.filter).toBe('')
    const config = {
      categories: '甲\n乙',
      series: [{ name: '耗时', kind: 'line', values: '1,3' }],
      softness: 0.8,
    }
    await wrapper.setProps({ config, values: { active: 1 } })
    expect(host.watchConfig()).toEqual(config)
    expect(host.watchValues()).toEqual({ active: 1 })
    expect(host.build(true)).toMatchObject({
      series: [{ name: '耗时', data: [1, 3] }],
    })
    expect(element.style.filter).toBe('blur(0.8px)')
    await wrapper.setProps({ config: { softness: 5 } })
    expect(element.style.filter).toBe('blur(2px)')
    await wrapper.setProps({ config: { softness: -1 } })
    expect(element.style.filter).toBe('')
  } finally {
    wrapper.unmount()
  }
})

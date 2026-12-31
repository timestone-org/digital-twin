/**
 * @fileoverview 折外三张小图的边界：过滤后无非零样本时不画空图，而是说一句话；
 * 偏差方向必须说出来（低估与高估的后果不一样）。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'

import ErrorHistogram from '@/pages/Hvac/ModelDetail/components/ErrorHistogram.vue'
import FoldStabilityBar from '@/pages/Hvac/ModelDetail/components/FoldStabilityBar.vue'
import TopErrorList from '@/pages/Hvac/ModelDetail/components/TopErrorList.vue'
import { prediction } from '@/testing/modelFixtures'

enableAutoUnmount(afterEach)

/** 误差分布图相关测试。 */
describe('误差分布', () => {
  /** 验证无非零样本时不渲染空图并显示提示文案。 */
  it('⚠ 无非零样本时不画空图，直说画不出来', () => {
    const wrapper = mount(ErrorHistogram, { props: { rows: [], hotMae: null } })
    expect(wrapper.find('svg').exists()).toBe(false)
    expect(wrapper.text()).toContain('无法展示误差分布')
  })

  /** 验证系统性低估时提示预测偏短及后果。 */
  it('系统性低估要点破后果，不只报一个数', () => {
    const wrapper = mount(ErrorHistogram, {
      props: {
        rows: [
          prediction({ actual_minutes: 30, p50: 20 }),
          prediction({ started_at: 'b', actual_minutes: 40, p50: 28 }),
        ],
        hotMae: 11,
      },
    })
    expect(wrapper.text()).toContain('预测偏短，提前量会不够')
  })

  /** 验证高估与无明显偏差时展示对应方向说明。 */
  it('高估只说偏长；几乎没偏差时说「基本无系统偏差」', () => {
    const high = mount(ErrorHistogram, {
      props: { rows: [prediction({ actual_minutes: 20, p50: 26 })], hotMae: 6 },
    })
    expect(high.text()).toContain('预测偏长')
    const flat = mount(ErrorHistogram, {
      props: { rows: [prediction({ actual_minutes: 24, p50: 24 })], hotMae: 1 },
    })
    expect(flat.text()).toContain('基本无系统偏差')
  })

  /** 验证直方图各柱包含误差区间与数量提示。 */
  it('每根条挂上「误差区间：几条」的悬停说明', () => {
    const wrapper = mount(ErrorHistogram, {
      props: { rows: [prediction({ actual_minutes: 20, p50: 24 })], hotMae: 4 },
    })
    const titles = wrapper.findAll('title').map((node) => node.text())
    expect(titles.some((text) => text.includes('条'))).toBe(true)
    expect(titles.some((text) => text.startsWith('误差 ≤'))).toBe(true)
  })
})

/** 按折稳定性图相关测试。 */
describe('按折稳定性', () => {
  /** 验证无折外数据时显示无法评估提示。 */
  it('一条折外都没有时说清楚，不画空条', () => {
    const wrapper = mount(FoldStabilityBar, { props: { stats: [] } })
    expect(wrapper.text()).toContain('无法评估各折稳定性')
  })

  /** 验证某折缺少非零样本时显示破折号并弱化展示。 */
  it('⚠ 某折无非零样本时给破折号并淡化，不画成 0', () => {
    const wrapper = mount(FoldStabilityBar, {
      props: {
        stats: [
          { fold: 1, hotMae: null, count: 4 },
          { fold: 2, hotMae: 12.1, count: 9 },
        ],
      },
    })
    expect(wrapper.text()).toContain('无非零样本')
    expect(wrapper.text()).toContain('—')
    expect(wrapper.text()).toContain('12.1 分钟')
    expect(wrapper.findAll('li')[0]?.classes()).toContain('opacity-50')
  })
})

/** 误差最大样本列表相关测试。 */
describe('误差最大的 5 次', () => {
  /** 验证无折外预测时展示空态提示。 */
  it('一条都没有时说清楚', () => {
    const wrapper = mount(TopErrorList, { props: { rows: [] } })
    expect(wrapper.text()).toContain('当前组合暂无折外预测')
  })

  /** 验证零时长样本保留在列表并标注严重误差。 */
  it('⚠ 零行照样上榜并标出来：实际 0 却预测 41 是严重错误', () => {
    const wrapper = mount(TopErrorList, {
      props: {
        rows: [
          prediction({ actual_minutes: 0, p50: 41.2 }),
          prediction({ started_at: 'b', actual_minutes: 20, p50: 24 }),
        ],
      },
    })
    expect(wrapper.text()).toContain('零时长')
    expect(wrapper.text()).toContain('实际 0 → 预测 41.2')
    expect(wrapper.text()).toContain('误差 +41.2 分钟')
    expect(wrapper.text()).toContain('误差 +4.0 分钟')
  })
})

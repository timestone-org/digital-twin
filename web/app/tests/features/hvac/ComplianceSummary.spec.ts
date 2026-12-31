/** @fileoverview 达标范围摘要组件的季节展示、空态与分组聚合单元测试。 */
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import ComplianceSummary from '@/features/hvac/ComplianceSummary.vue'

/** 验证同房间不同季节并存以及单边不限范围的展示格式。 */
it('同一房间可以同时显示冬季和非冬季，单边不限不会变成零', () => {
  const wrapper = mount(ComplianceSummary, {
    props: {
      items: [
        {
          serial: 'K01',
          season: 'winter',
          limits: [
            {
              metric: 'workshop_temp_avg',
              lower_limit: '20.00',
              upper_limit: '24.00',
            },
            {
              metric: 'workshop_humidity_avg',
              lower_limit: '45',
              upper_limit: '55',
            },
          ],
        },
        {
          serial: 'K02',
          season: 'non_winter',
          limits: [
            {
              metric: 'workshop_temp_avg',
              lower_limit: null,
              upper_limit: '28',
            },
          ],
        },
      ],
    },
  })
  expect(wrapper.text()).toContain(
    'K01 · 冬季 · 温度 20.00～24.00 ℃，湿度 45～55 %RH',
  )
  expect(wrapper.text()).toContain('K02 · 非冬季 · 温度 不限～28 ℃')
})

/** 验证无快照与未限制范围两种状态的不同展示。 */
it('未配置范围与没有快照是两种不同的展示', () => {
  const empty = mount(ComplianceSummary, { props: { items: [] } })
  expect(empty.text()).toBe('')
  const unrestricted = mount(ComplianceSummary, {
    props: { items: [{ serial: 'K01', season: 'non_winter', limits: [] }] },
  })
  expect(unrestricted.text()).toContain('未限制范围')
})

/** 验证仅合并季节与范围一致的机组并保留全部序号。 */
it('只合并季节和范围相同的机组，保留所有空调序号', () => {
  const wrapper = mount(ComplianceSummary, {
    props: {
      items: [
        { serial: 'K11', season: 'winter', limits: [] },
        { serial: 'K12', season: 'winter', limits: [] },
        { serial: 'K13', season: 'non_winter', limits: [] },
      ],
    },
  })
  expect(wrapper.text()).toContain('K11、K12 · 冬季 · 未限制范围')
  expect(wrapper.text()).toContain('K13 · 非冬季 · 未限制范围')
})

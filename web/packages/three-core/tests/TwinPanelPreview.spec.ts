/** @fileoverview 平面卡片预览复用运行态字段渲染与安全文本。 */
import { normalizeTwinConfig } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import TwinPanelPreview from '../src/TwinPanelPreview.vue'

/** 验证多字段预览完整保留读数并允许键盘进入滚动区。 */
it('多字段预览完整保留读数并允许键盘进入滚动区', () => {
  const panel = normalizeTwinConfig({
    panels: [
      {
        fields: Array.from({ length: 60 }, (_, index) => ({
          key: `f-${index}`,
          label: `参数-${index}`,
          staticText: `${index}`,
        })),
      },
    ],
  }).panels[0]
  if (panel === undefined) throw new Error('missing panel')
  const wrapper = mount(TwinPanelPreview, { props: { panel, values: {} } })

  expect(wrapper.attributes('role')).toBe('region')
  expect(wrapper.attributes('tabindex')).toBe('0')
  expect(wrapper.findAll('.twin-panel__row')).toHaveLength(60)
  expect(wrapper.text()).toContain('参数-59')
  wrapper.unmount()
})

/** 验证实时值、零值与无数据的显示及样式和字段修改同步。 */
it('显示实时值、零值与无数据，样式和字段修改同步', async () => {
  const panel = normalizeTwinConfig({
    panels: [
      {
        id: 'p',
        name: '<img src=x>',
        fields: [{ key: 't', label: '温度', unit: '℃', decimals: 1 }],
      },
    ],
  }).panels[0]
  if (panel === undefined) throw new Error('missing panel')
  const wrapper = mount(TwinPanelPreview, {
    props: { panel, values: { 'p::t': { value: 12.5 } } },
  })
  expect(wrapper.text()).toContain('12.5')
  expect(wrapper.find('img').exists()).toBe(false)
  await wrapper.setProps({ values: { 'p::t': { value: 0 } } })
  expect(wrapper.text()).toContain('0.0')
  await wrapper.setProps({ values: { 'p::t': { value: null } } })
  expect(wrapper.text()).toContain('—')
  await wrapper.setProps({
    panel: {
      ...panel,
      name: '新的标题',
      style: { ...panel.style, variant: 'tag' },
    },
  })
  expect(wrapper.text()).toContain('新的标题')
  expect(wrapper.find('.twin-panel--tag').exists()).toBe(true)
  wrapper.unmount()
})

/** 验证表格式详情保留字段绑定和单位并同步更新读数。 */
it('表格式详情保留字段绑定和单位，并按相同的表头、行结构更新读数', async () => {
  const panel = normalizeTwinConfig({
    panels: [
      {
        id: 'p',
        fields: [
          { key: 'flow', label: '出口流量', unit: 'Nm³/h', decimals: 1 },
        ],
      },
    ],
  }).panels[0]
  if (!panel) throw new Error('missing panel')
  const wrapper = mount(TwinPanelPreview, {
    props: {
      panel,
      detailLayout: true,
      tableLayout: true,
      values: { 'p::flow': { value: 2226.2 } },
    },
  })
  expect(wrapper.findAll('thead th').map((e) => e.text())).toEqual([
    '参数',
    '实时值',
  ])
  expect(wrapper.get('tbody th').text()).toBe('出口流量')
  expect(wrapper.get('tbody td').text()).toBe('2226.2 Nm³/h')
  await wrapper.setProps({ values: { 'p::flow': { value: 0 } } })
  expect(wrapper.get('tbody td').text()).toBe('0.0 Nm³/h')
  wrapper.unmount()
})

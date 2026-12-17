// @vitest-environment happy-dom
/** @fileoverview 大屏属性面板的报告模板选择器：加载目录、保留目录外编码与失败降级手填。 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { DtInput, DtSelect } from '@dt/ui'
import type { ConfigField } from '@dt/contracts'
import * as api from '@/api/reports'
import ReportTemplateControl from '@/features/dashboard/controls/ReportTemplateControl.vue'

const FIELD: ConfigField = {
  key: 'templateCode',
  label: '报告模板',
  type: 'report-template',
  default: '',
}

afterEach(() => vi.restoreAllMocks())

it('从报告模板目录填充下拉并保留已选目录外编码', async () => {
  vi.spyOn(api, 'listReportChoices').mockResolvedValue([
    {
      id: 't1',
      code: 'energy_monthly',
      name: '能耗月报',
      description: null,
      granularity: 'month',
      is_enabled: true,
      row_version: 1,
      created_at: '2026-11-01T00:00:00Z',
      updated_at: '2026-11-01T00:00:00Z',
    },
  ])
  const wrapper = mount(ReportTemplateControl, {
    props: {
      field: FIELD,
      value: 'legacy_code',
      controlId: 'ctrl-1',
    },
  })
  await flushPromises()
  const select = wrapper.findComponent(DtSelect)
  expect(select.exists()).toBe(true)
  const options = select.props('options') as { value: string; label: string }[]
  expect(options.map((item) => item.value)).toEqual([
    '',
    'energy_monthly',
    'legacy_code',
  ])
  select.vm.$emit('update:modelValue', 'energy_monthly')
  expect(wrapper.emitted('update')).toEqual([['energy_monthly', false]])
  wrapper.unmount()
})

it('目录加载失败时退回手动输入框并给出提示', async () => {
  vi.spyOn(api, 'listReportChoices').mockRejectedValue(new Error('无权限'))
  const wrapper = mount(ReportTemplateControl, {
    props: {
      field: FIELD,
      value: 'green',
      controlId: 'ctrl-2',
    },
  })
  await flushPromises()
  expect(wrapper.text()).toContain('报告模板目录加载失败')
  const input = wrapper.findComponent(DtInput)
  expect(input.exists()).toBe(true)
  input.vm.$emit('update:modelValue', ' custom_tpl ')
  expect(wrapper.emitted('update')).toEqual([['custom_tpl', false]])
  wrapper.unmount()
})

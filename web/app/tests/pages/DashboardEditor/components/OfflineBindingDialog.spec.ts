/** @fileoverview 离线绑定模版入口和预览确认契约。 */
import { mount } from '@vue/test-utils'
import { DtFilePicker } from '@dt/ui'
import { describe, expect, it } from 'vitest'

import OfflineBindingDialog from '@/pages/DashboardEditor/components/OfflineBindingDialog.vue'
import type { OfflineBindingPlan } from '@/pages/DashboardEditor/scripts/offlineBindingTypes'

const PLAN: OfflineBindingPlan = {
  changeCount: 1,
  errorCount: 0,
  nodes: [],
  rows: [
    {
      rowNumber: 4,
      nodeLabel: '温度趋势',
      slotLabel: '历史序列',
      before: 'opcua / INLET_01',
      after: 'opcua / INLET_02',
      status: 'change',
      message: '替换点位',
    },
  ],
}

function openDialog() {
  return mount(OfflineBindingDialog, {
    props: {
      open: true,
      working: null,
      blocked: '',
      error: '',
      review: null,
      canApply: false,
    },
    global: { stubs: { Teleport: true } },
  })
}

async function press(wrapper: ReturnType<typeof openDialog>, label: string) {
  const button = wrapper
    .findAll('button')
    .find((control) => control.text() === label)
  expect(button, `没有「${label}」按钮`).toBeDefined()
  await button?.trigger('click')
}

describe('离线绑定弹窗', () => {
  it('两种格式均有模板出口，选文件只进入预览', async () => {
    const wrapper = openDialog()
    try {
      await press(wrapper, '导出 Excel 模板')
      await press(wrapper, '导出 CSV 模板')
      expect(wrapper.emitted('export')).toEqual([['xlsx'], ['csv']])
      const file = new File([], '回填.csv')
      const picker = wrapper.getComponent(DtFilePicker)
      expect(picker.props('accept')).toBe('.xlsx,.csv')
      picker.vm.$emit('select', [file])
      expect(wrapper.emitted('preview')).toEqual([[file]])
      expect(wrapper.emitted('apply')).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })

  it('预览展示原点位和目标点位，校验通过才可确认', async () => {
    const wrapper = openDialog()
    try {
      await wrapper.setProps({ review: { fileName: '回填.xlsx', plan: PLAN } })
      expect(wrapper.text()).toContain('第 4 行')
      expect(wrapper.text()).toContain('opcua / INLET_01')
      expect(wrapper.text()).toContain('opcua / INLET_02')
      const button = wrapper
        .findAll('button')
        .find((item) => item.text() === '确认并保存')
      expect(button?.attributes('disabled')).toBe('')
      await wrapper.setProps({ canApply: true })
      await press(wrapper, '确认并保存')
      expect(wrapper.emitted('apply')).toEqual([[]])
    } finally {
      wrapper.unmount()
    }
  })
})

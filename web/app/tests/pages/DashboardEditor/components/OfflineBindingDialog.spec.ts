/** @fileoverview 离线绑定模版入口和预览确认契约。 */
import { mount } from '@vue/test-utils'
import { DtFilePicker, DtModal, DtPagination } from '@dt/ui'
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

  it('支持空文件忽略、错误/阻塞/预览中/零变更/分页与关闭回调', async () => {
    const wrapper = openDialog()
    try {
      wrapper.getComponent(DtFilePicker).vm.$emit('select', [])
      expect(wrapper.emitted('preview')).toBeUndefined()

      await wrapper.setProps({ error: '导入出错' })
      expect(wrapper.text()).toContain('导入出错')

      await wrapper.setProps({ error: '', blocked: '缺少权限' })
      expect(wrapper.text()).toContain('缺少权限')

      await wrapper.setProps({ blocked: '', working: 'preview' })
      expect(wrapper.text()).toContain('正在核对大屏版本')

      const manyRows = Array.from({ length: 22 }, (_, i) => ({
        rowNumber: i + 1,
        nodeLabel: `节点 ${i + 1}`,
        slotLabel: '读数',
        before: i === 0 ? '' : 'old',
        after: i === 0 ? '' : 'new',
        status: i === 5 ? ('error' as const) : ('change' as const),
        message: i === 5 ? '点位不存在' : '替换',
      }))
      await wrapper.setProps({
        working: null,
        review: {
          fileName: 'many.xlsx',
          plan: {
            changeCount: 0,
            errorCount: 1,
            nodes: [],
            rows: manyRows,
          },
        },
      })
      expect(wrapper.text()).toContain('1 条需修正')
      expect(wrapper.text()).toContain('修正表格中的错误后重新导入')

      const pager = wrapper.getComponent(DtPagination)
      pager.vm.$emit('update:page', 2)
      pager.vm.$emit('update:size', 10)
      await wrapper.setProps({
        review: {
          fileName: 'empty.xlsx',
          plan: { changeCount: 0, errorCount: 0, nodes: [], rows: [] },
        },
      })
      expect(wrapper.text()).toContain('表格没有需要保存的绑定变更')

      wrapper.getComponent(DtModal).vm.$emit('update:modelValue', false)
      await press(wrapper, '关闭')
      expect(wrapper.emitted('update:open')).toEqual([[false], [false]])
    } finally {
      wrapper.unmount()
    }
  })
})

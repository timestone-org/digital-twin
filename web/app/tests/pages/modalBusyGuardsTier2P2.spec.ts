/**
 * @fileoverview 验证工作台与新建报告模板弹窗在写请求在途期间忽略关闭事件且阻止重复提交。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { ReportTemplate } from '@dt/contracts'
import { DtModal } from '@dt/ui'

import * as reportsApi from '@/api/reports'
import NewProjectDialog from '@/pages/Home/components/NewProjectDialog.vue'
import CreateTemplateDialog from '@/pages/Reports/Templates/components/CreateTemplateDialog.vue'

// 测试用报告模板夹具
const SAMPLE_TEMPLATE: ReportTemplate = {
  id: 'tpl-1',
  code: 'daily_ops',
  name: '日常运行报告',
  description: null,
  granularity: 'day',
  doc_json: { type: 'doc', content: [] },
  page_json: {},
  metrics: [],
  is_enabled: true,
  row_version: 1,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** 验证弹窗在请求进行期间的防关闭与防重复提交守卫。 */
describe('Tier-2 弹窗在途防关闭与防重提交守卫', () => {
  /** 验证新建项目弹窗加载期间阻止关闭且空闲后恢复关闭。 */
  it('NewProjectDialog 在 loading=true 时忽略 DtModal 的关闭事件，空闲后恢复关闭', async () => {
    const wrapper = mount(NewProjectDialog, {
      props: { open: true, loading: true },
      attachTo: document.body,
    })
    await flushPromises()

    const modal = wrapper.getComponent(DtModal)
    expect(modal.props('closeOnBackdrop')).toBe(false)
    modal.vm.$emit('update:modelValue', false)
    await flushPromises()
    expect(wrapper.emitted('update:open')).toBeUndefined()

    await wrapper.setProps({ loading: false })
    modal.vm.$emit('update:modelValue', false)
    await flushPromises()
    expect(wrapper.emitted('update:open')).toEqual([[false]])
    wrapper.unmount()
  })

  /** 验证创建模板弹窗保存期间阻止关闭和重复提交。 */
  it('CreateTemplateDialog 在保存请求在途时忽略关闭事件并阻止重复提交', async () => {
    const gate: { release: (() => void) | null } = { release: null }
    const createSpy = vi.spyOn(reportsApi, 'createReport').mockImplementation(
      () =>
        new Promise((resolve) => {
          gate.release = () => resolve(SAMPLE_TEMPLATE)
        }),
    )

    const wrapper = mount(CreateTemplateDialog, {
      props: { modelValue: true },
      attachTo: document.body,
    })
    await flushPromises()

    const inputs = [
      ...document.body.querySelectorAll<HTMLInputElement>('input'),
    ]
    expect(inputs.length).toBeGreaterThanOrEqual(2)
    if (inputs[0]) {
      inputs[0].value = '日常运行报告'
      inputs[0].dispatchEvent(new Event('input'))
    }
    if (inputs[1]) {
      inputs[1].value = 'daily_ops'
      inputs[1].dispatchEvent(new Event('input'))
    }
    await flushPromises()

    const submitBtn = [...document.body.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('创建并编辑'),
    )
    submitBtn?.click()
    submitBtn?.click()
    await flushPromises()
    expect(createSpy).toHaveBeenCalledTimes(1)

    const modal = wrapper.getComponent(DtModal)
    expect(modal.props('closeOnBackdrop')).toBe(false)
    modal.vm.$emit('update:modelValue', false)
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    gate.release?.()
    await flushPromises()
    expect(wrapper.emitted('created')).toEqual([[SAMPLE_TEMPLATE]])
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
    wrapper.unmount()
  })
})

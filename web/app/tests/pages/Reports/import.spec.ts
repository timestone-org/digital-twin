/** @fileoverview Word 导入的进度、丢失清单、创建与取消。 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { DtButton, DtFilePicker, DtInput, DtModal } from '@dt/ui'
import type { ReportRenderDetail, ReportTemplate } from '@dt/contracts'
import * as api from '@/api/reports'
import ImportDialog from '@/pages/Reports/Templates/components/ImportDialog.vue'
import { useAuthStore } from '@/stores/auth'
import { readImportRecovery } from '@/pages/Reports/Templates/scripts/importRecovery'

const stamp = '2026-08-01T00:00:00.000Z'
/**
 * 设置当前登录用户与报告管理权限。
 * @param id 用户标识。
 */
function signIn(id: string): void {
  useAuthStore().user = {
    id,
    username: id,
    email: '',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: stamp,
    updated_at: stamp,
    role: { id: 'r', name: 'admin', description: null, is_builtin: true },
    permissions: ['report:view', 'report:manage'],
    direct_permissions: [],
    role_permissions: ['report:view', 'report:manage'],
  }
}
beforeEach(() => {
  window.sessionStorage.clear()
  setActivePinia(createPinia())
  signIn('import-user')
})
/**
 * 构造指定状态的 Word 导入任务详情。
 * @param status 任务状态。
 */
function job(status: ReportRenderDetail['status']): ReportRenderDetail {
  return {
    id: 'j1',
    template_id: null,
    schedule_id: null,
    period: '',
    granularity: 'month',
    timezone: 'UTC',
    kind: 'import',
    status,
    warnings: [],
    error: null,
    created_at: stamp,
    started_at: null,
    finished_at: null,
    preview: null,
    imported:
      status === 'succeeded'
        ? {
            doc_json: {
              type: 'doc',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: '导入正文' }],
                },
              ],
            },
            page_json: {},
            dropped: ['批注未导入'],
          }
        : null,
  }
}
/** 构造测试用导入后生成的报告模板。 */
function report(): ReportTemplate {
  return {
    id: 'r1',
    code: 'imported',
    name: '月报',
    description: null,
    granularity: 'month',
    is_enabled: true,
    row_version: 1,
    created_at: stamp,
    updated_at: stamp,
    doc_json: { type: 'doc' },
    metrics: [],
    page_json: {},
  }
}
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** Word 导入弹窗流程测试集。 */
describe('Word 导入', () => {
  /** 验证重新挂载后继续查询已上传任务并恢复模板名称与编码。 */
  it('刷新后继续查询已上传任务，并恢复创建模板名称编码', async () => {
    vi.spyOn(api, 'importReport').mockResolvedValue(job('pending'))
    vi.spyOn(api, 'getReportRender').mockResolvedValue(job('succeeded'))
    const first = mount(ImportDialog, {
      props: { modelValue: true },
      global: { stubs: { teleport: true } },
    })
    first
      .findComponent(DtFilePicker)
      .vm.$emit('select', [new File(['x'], '月报.docx')])
    await flushPromises()
    first
      .findAllComponents(DtInput)
      .find((input) => input.props('label') === '模板编码')
      ?.vm.$emit('update:modelValue', 'restored')
    await flushPromises()
    expect(readImportRecovery('import-user')).toEqual({
      jobId: 'j1',
      name: '月报',
      code: 'restored',
    })
    first.unmount()
    const reopened = mount(ImportDialog, {
      props: { modelValue: true },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    expect(api.importReport).toHaveBeenCalledTimes(1)
    expect(api.getReportRender).toHaveBeenCalledTimes(2)
    expect(reopened.text()).toContain('批注未导入')
    expect(
      reopened
        .findAllComponents(DtInput)
        .find((input) => input.props('label') === '模板编码')
        ?.props('modelValue'),
    ).toBe('restored')
    reopened.unmount()
  })
  /** 验证切换账号不会恢复其他账号的任务且切回本人可继续。 */
  it('切换账号不恢复其他账号的任务，切回本人可继续', async () => {
    vi.spyOn(api, 'importReport').mockResolvedValue(job('pending'))
    vi.spyOn(api, 'getReportRender')
      .mockResolvedValueOnce(job('pending'))
      .mockResolvedValue(job('succeeded'))
    const wrapper = mount(ImportDialog, {
      props: { modelValue: true },
      global: { stubs: { teleport: true } },
    })
    wrapper
      .findComponent(DtFilePicker)
      .vm.$emit('select', [new File(['x'], '月报.docx')])
    await flushPromises()
    signIn('other-user')
    await flushPromises()
    expect(api.getReportRender).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).not.toContain('文件已上传，等待后台转换')
    signIn('import-user')
    await flushPromises()
    expect(api.getReportRender).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('批注未导入')
    wrapper.unmount()
  })
  /** 验证任务已上传待处理时显示等待转换提示文案。 */
  it('已上传但尚未被后台领取时显示等待转换', async () => {
    vi.spyOn(api, 'importReport').mockResolvedValue(job('pending'))
    vi.spyOn(api, 'getReportRender').mockResolvedValue(job('pending'))
    const wrapper = mount(ImportDialog, {
      props: { modelValue: true },
      global: { stubs: { teleport: true } },
    })
    wrapper
      .findComponent(DtFilePicker)
      .vm.$emit('select', [new File(['x'], 'file.docx')])
    await flushPromises()
    expect(wrapper.text()).toContain('文件已上传，等待后台转换')
    expect(wrapper.text()).toContain('关闭窗口不会取消后台任务')
    wrapper.unmount()
  })
  /** 验证轮询中断后可继续查询当前任务而无需重新上传。 */
  it('查询断开可继续查看当前任务，无需重复上传', async () => {
    vi.spyOn(api, 'importReport').mockResolvedValue(job('pending'))
    vi.spyOn(api, 'getReportRender')
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValue(job('succeeded'))
    const wrapper = mount(ImportDialog, {
      props: { modelValue: true },
      global: { stubs: { teleport: true } },
    })
    wrapper
      .findComponent(DtFilePicker)
      .vm.$emit('select', [new File(['x'], 'file.docx')])
    await flushPromises()
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '继续查看转换进度')
      ?.trigger('click')
    await flushPromises()
    expect(api.importReport).toHaveBeenCalledTimes(1)
    expect(api.getReportRender).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('批注未导入')
    wrapper.unmount()
  })
  /** 验证关闭弹窗暂停轮询并在重新打开后恢复进度查询。 */
  it('关闭后重新打开会恢复当前任务进度', async () => {
    vi.useFakeTimers()
    vi.spyOn(api, 'importReport').mockResolvedValue(job('pending'))
    vi.spyOn(api, 'getReportRender')
      .mockResolvedValueOnce(job('pending'))
      .mockResolvedValue(job('succeeded'))
    const wrapper = mount(ImportDialog, {
      props: { modelValue: true },
      global: { stubs: { teleport: true } },
    })
    wrapper
      .findComponent(DtFilePicker)
      .vm.$emit('select', [new File(['x'], 'file.docx')])
    await flushPromises()
    await wrapper.setProps({ modelValue: false })
    await vi.advanceTimersByTimeAsync(2000)
    expect(api.getReportRender).toHaveBeenCalledTimes(1)
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    expect(api.getReportRender).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('批注未导入')
    wrapper.unmount()
  })
  /** 验证展示未导入项清单后可使用导入内容创建模板。 */
  it('展示丢失清单后用实际正文创建模板', async () => {
    vi.spyOn(api, 'importReport').mockResolvedValue(job('pending'))
    vi.spyOn(api, 'getReportRender').mockResolvedValue(job('succeeded'))
    vi.spyOn(api, 'createReport').mockResolvedValue(report())
    const wrapper = mount(ImportDialog, {
      props: { modelValue: true },
      global: { stubs: { teleport: true } },
    })
    wrapper
      .findComponent(DtFilePicker)
      .vm.$emit('select', [new File(['Word'], '月报.docx')])
    await flushPromises()
    expect(wrapper.text()).toContain('批注未导入')
    wrapper
      .findAllComponents(DtInput)
      .find((input) => input.props('label') === '模板编码')
      ?.vm.$emit('update:modelValue', 'imported')
    await flushPromises()
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '使用导入内容创建模板')
      ?.trigger('click')
    await flushPromises()
    expect(api.createReport).toHaveBeenCalledWith(
      expect.objectContaining({
        name: '月报',
        code: 'imported',
        doc_json: expect.objectContaining({ content: expect.any(Array) }),
      }),
    )
    expect(wrapper.emitted('created')?.[0]?.[0]).toEqual(report())
    expect(readImportRecovery('import-user')).toBeNull()
    wrapper.unmount()
  })
  /** 验证浏览器存储不可用时导入仍可继续并提示保持页面打开。 */
  it('存储不可用时仍可导入，提示保持页面打开', async () => {
    vi.spyOn(window.sessionStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    vi.spyOn(api, 'importReport').mockResolvedValue(job('pending'))
    vi.spyOn(api, 'getReportRender').mockResolvedValue(job('succeeded'))
    const wrapper = mount(ImportDialog, {
      props: { modelValue: true },
      global: { stubs: { teleport: true } },
    })
    wrapper
      .findComponent(DtFilePicker)
      .vm.$emit('select', [new File(['x'], '月报.docx')])
    await flushPromises()
    expect(wrapper.text()).toContain('浏览器未能保存恢复记录')
    expect(wrapper.text()).toContain('批注未导入')
    wrapper.unmount()
  })
  /** 验证放弃导入后清除恢复记录且后续不再接续该任务。 */
  it('明确放弃后清除恢复记录，刷新不再接续该任务', async () => {
    vi.spyOn(api, 'importReport').mockResolvedValue(job('pending'))
    vi.spyOn(api, 'getReportRender').mockResolvedValue(job('pending'))
    const wrapper = mount(ImportDialog, {
      props: { modelValue: true },
      global: { stubs: { teleport: true } },
    })
    wrapper
      .findComponent(DtFilePicker)
      .vm.$emit('select', [new File(['x'], '月报.docx')])
    await flushPromises()
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '放弃此次导入')
      ?.trigger('click')
    expect(readImportRecovery('import-user')).toBeNull()
    wrapper.unmount()
    const reopened = mount(ImportDialog, {
      props: { modelValue: true },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    expect(api.getReportRender).toHaveBeenCalledTimes(1)
    expect(reopened.text()).not.toContain('文件已上传，等待后台转换')
    reopened.unmount()
  })
  /** 验证任务成功但缺少导入结果时报告结果不可用。 */
  it('后台返回成功却没有导入结果时明确报告结果不可用', async () => {
    vi.spyOn(api, 'importReport').mockResolvedValue(job('pending'))
    vi.spyOn(api, 'getReportRender').mockResolvedValue({
      ...job('succeeded'),
      imported: null,
    })
    const wrapper = mount(ImportDialog, {
      props: { modelValue: true },
      global: { stubs: { teleport: true } },
    })
    wrapper
      .findComponent(DtFilePicker)
      .vm.$emit('select', [new File(['x'], 'file.docx')])
    await flushPromises()
    expect(wrapper.text()).toContain('转换任务未返回可用结果')
    expect(wrapper.findAllComponents(DtInput)).toHaveLength(0)
    wrapper.unmount()
  })
  /** 验证拒绝非 Word 文件并在上传失败时保留错误状态。 */
  it('不接受非 Word 文件，失败状态保持可见', async () => {
    vi.spyOn(api, 'importReport').mockRejectedValue(new Error('network'))
    const wrapper = mount(ImportDialog, {
      props: { modelValue: true },
      global: { stubs: { teleport: true } },
    })
    wrapper
      .findComponent(DtFilePicker)
      .vm.$emit('select', [new File(['x'], 'file.exe')])
    await flushPromises()
    expect(wrapper.text()).toContain('请选择不超过 10 MB')
    expect(api.importReport).not.toHaveBeenCalled()
    wrapper
      .findComponent(DtFilePicker)
      .vm.$emit('select', [new File(['x'], 'file.docx')])
    await flushPromises()
    expect(wrapper.text()).toContain('请求失败')
    wrapper.unmount()
  })
  /** 验证转换失败显示错误原因并在关闭弹窗后停止轮询。 */
  it('后台转换失败显示原因，关弹窗停止轮询', async () => {
    vi.useFakeTimers()
    vi.spyOn(api, 'importReport').mockResolvedValue(job('pending'))
    vi.spyOn(api, 'getReportRender')
      .mockResolvedValueOnce(job('running'))
      .mockResolvedValueOnce({ ...job('failed'), error: '文档结构损坏' })
    const wrapper = mount(ImportDialog, {
      props: { modelValue: true },
      global: { stubs: { teleport: true } },
    })
    wrapper
      .findComponent(DtFilePicker)
      .vm.$emit('select', [new File(['x'], 'file.docx')])
    await flushPromises()
    await vi.advanceTimersByTimeAsync(2000)
    expect(wrapper.text()).toContain('文档结构损坏')
    await wrapper.setProps({ modelValue: false })
    await vi.advanceTimersByTimeAsync(2000)
    expect(api.getReportRender).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  /** 验证创建模板进行中禁止关闭弹窗且完成后重置导入状态。 */
  it('⚠ 创建在飞时关不掉弹窗，创建完再打开不会把同一份导入再给一遍', async () => {
    vi.spyOn(api, 'importReport').mockResolvedValue(job('pending'))
    vi.spyOn(api, 'getReportRender').mockResolvedValue(job('succeeded'))
    /** 延迟完成创建请求的响应句柄。 */
    let release: (value: ReportTemplate) => void = () => undefined
    vi.spyOn(api, 'createReport').mockReturnValue(
      new Promise((done) => {
        release = done
      }),
    )
    const wrapper = mount(ImportDialog, {
      props: { modelValue: true },
      global: { stubs: { teleport: true } },
    })
    wrapper
      .findComponent(DtFilePicker)
      .vm.$emit('select', [new File(['Word'], '月报.docx')])
    await flushPromises()
    wrapper
      .findAllComponents(DtInput)
      .find((input) => input.props('label') === '模板编码')
      ?.vm.$emit('update:modelValue', 'imported')
    await flushPromises()
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '使用导入内容创建模板')
      ?.trigger('click')
    wrapper.findComponent(DtModal).vm.$emit('update:modelValue', false)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    release(report())
    await flushPromises()
    expect(wrapper.emitted('created')).toHaveLength(1)
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    expect(wrapper.text()).not.toContain('批注未导入')
    const create = wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '使用导入内容创建模板')
    expect(create?.attributes('disabled')).toBeDefined()
    const closes = wrapper.emitted('update:modelValue')?.length ?? 0
    wrapper.findComponent(DtModal).vm.$emit('update:modelValue', false)
    expect(wrapper.emitted('update:modelValue')).toHaveLength(closes + 1)
    wrapper.unmount()
  })
})

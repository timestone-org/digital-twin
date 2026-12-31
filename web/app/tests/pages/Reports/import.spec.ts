/** @fileoverview Word 导入、新建模板重置与数据源配置弹窗交互契约测试。 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import {
  DtButton,
  DtCheckbox,
  DtFilePicker,
  DtInput,
  DtModal,
  DtSelect,
  DtTextarea,
  useConfirm,
  useToast,
} from '@dt/ui'
import type {
  ReportApiConnectionItem,
  ReportRenderDetail,
  ReportTemplate,
} from '@dt/contracts'
import * as api from '@/api/reports'
import ApiConnectionDialog from '@/pages/Reports/Editor/components/ApiConnectionDialog.vue'
import ApiSourcePanel from '@/pages/Reports/Editor/components/ApiSourcePanel.vue'
import CollectSourcePanel from '@/pages/Reports/Editor/components/CollectSourcePanel.vue'
import {
  MAX_COLLECT_SOURCES,
  type CollectSource,
} from '@/pages/Reports/Editor/scripts/collectSourceForm'
import CreateTemplateDialog from '@/pages/Reports/Templates/components/CreateTemplateDialog.vue'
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
  useConfirm().resolve(false)
  useToast().clear()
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
    const setItem = vi
      .spyOn(window.sessionStorage, 'setItem')
      .mockImplementation(() => {
        throw new Error('quota')
      })
    try {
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
    } finally {
      setItem.mockRestore()
    }
  })
  /** 验证放弃导入前需二次确认，确认后清除恢复记录且后续不再接续该任务。 */
  it('明确放弃前需二次确认，确认后清除恢复记录且刷新不再接续该任务', async () => {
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
    expect(useConfirm().pending.value?.danger).toBe(true)
    useConfirm().resolve(false)
    await flushPromises()
    expect(readImportRecovery('import-user')).not.toBeNull()
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '放弃此次导入')
      ?.trigger('click')
    useConfirm().resolve(true)
    await flushPromises()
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

  /** 验证导入弹窗页脚提供中性幽灵关闭按钮且提交期间禁用关闭。 */
  it('页脚提供中性 ghost 关闭按钮，创建提交中禁用关闭', async () => {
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
    /** 查找导入弹窗页脚的关闭按钮。 */
    const footerClose = () =>
      wrapper
        .findAllComponents(DtButton)
        .find((button) => button.text() === '关闭')
    expect(footerClose()?.props('variant')).toBe('ghost')
    expect(footerClose()?.props('intent')).toBe('neutral')
    await footerClose()?.trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])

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
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(true)
    expect(footerClose()?.props('disabled')).toBe(true)
    release(report())
    await flushPromises()
    wrapper.unmount()
  })
})

/** 新建报告模板弹窗状态重置测试集。 */
describe('CreateTemplateDialog 重开重置', () => {
  /** 验证关闭并重新打开弹窗时清空草稿字段及错误提示。 */
  it('关闭后重新打开清空旧草稿、编码校验错与服务端错误', async () => {
    vi.spyOn(api, 'createReport').mockRejectedValueOnce(new Error('服务异常'))
    const wrapper = mount(CreateTemplateDialog, {
      props: { modelValue: true },
      global: { stubs: { teleport: true } },
    })
    /**
     * 按标签查找新建弹窗中的输入框。
     * @param label 输入框标签文案
     */
    const inputByLabel = (label: string) =>
      wrapper
        .findAllComponents(DtInput)
        .find((item) => item.props('label') === label)

    inputByLabel('报告名称')?.vm.$emit('update:modelValue', '草稿月报')
    inputByLabel('模板编码')?.vm.$emit('update:modelValue', '1bad')
    wrapper.getComponent(DtTextarea).vm.$emit('update:modelValue', '旧说明')
    await flushPromises()
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '创建并编辑')
      ?.trigger('click')
    await flushPromises()
    expect(inputByLabel('模板编码')?.props('error')).not.toBe('')

    inputByLabel('模板编码')?.vm.$emit('update:modelValue', 'valid_code')
    await flushPromises()
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '创建并编辑')
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('请求失败')

    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()

    expect(inputByLabel('报告名称')?.props('modelValue')).toBe('')
    expect(inputByLabel('模板编码')?.props('modelValue')).toBe('')
    expect(inputByLabel('模板编码')?.props('error')).toBe('')
    expect(wrapper.getComponent(DtTextarea).props('modelValue')).toBe('')
    expect(wrapper.text()).not.toContain('请求失败')
    expect(wrapper.getComponent(DtModal).props('dirty')).toBe(false)
    wrapper.unmount()
  })
})

/**
 * 构造测试用采集数据源配置项。
 * @param index 数据源序号
 */
function sampleCollectSource(index: number): CollectSource {
  return {
    code: `src_${index}`,
    name: `采集源 ${index}`,
    mode: 'live',
    bucket: 'hour',
    agg: 'avg',
    offset: 0,
    window: null,
    points: [
      {
        node_key: `s1:p${index}`,
        key: `p${index}`,
        name: `点位 ${index}`,
        unit: null,
      },
    ],
  }
}

/** 采集来源、API 来源与连接管理弹窗边界契约测试集。 */
describe('数据源与 HTTP 连接弹窗边界', () => {
  /** 验证采集数据源数量达到上限时禁用复制并拦截保存，且弹窗页脚提供取消按钮。 */
  it('CollectSourcePanel 满额禁用复制并拦截保存，页脚取消可关闭弹窗', async () => {
    const full = Array.from({ length: MAX_COLLECT_SOURCES }, (_, idx) =>
      sampleCollectSource(idx),
    )
    const fullWrapper = mount(CollectSourcePanel, {
      props: {
        modelValue: full,
        metrics: [],
        document: { type: 'doc', content: [] },
        disabled: false,
      },
      global: { stubs: { teleport: true, PointPickerDialog: true } },
    })
    const copyBtn = fullWrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '复制')
    expect(copyBtn?.props('disabled')).toBe(true)
    fullWrapper.unmount()

    const almostFull = full.slice(0, MAX_COLLECT_SOURCES - 1)
    const wrapper = mount(CollectSourcePanel, {
      props: {
        modelValue: almostFull,
        metrics: [],
        document: { type: 'doc', content: [] },
        disabled: false,
      },
      global: { stubs: { teleport: true, PointPickerDialog: true } },
    })
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '复制')
      ?.trigger('click')
    await flushPromises()
    await wrapper.setProps({ modelValue: full })
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '应用采集数据源')
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain(
      `最多只能配置 ${MAX_COLLECT_SOURCES} 个采集数据源`,
    )
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    const cancelBtn = wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '取消')
    expect(cancelBtn?.props('variant')).toBe('ghost')
    expect(cancelBtn?.props('intent')).toBe('neutral')
    await cancelBtn?.trigger('click')
    await flushPromises()
    expect(wrapper.getComponent(DtModal).props('modelValue')).toBe(false)
    wrapper.unmount()
  })

  /** 验证 API 数据源弹窗页脚提供中性取消按钮并可关闭弹窗。 */
  it('ApiSourcePanel 弹窗页脚提供取消按钮并关闭弹窗', async () => {
    vi.spyOn(api, 'reportApiConnections').mockResolvedValue([
      { code: 'mes', name: 'MES 接口' },
    ])
    const wrapper = mount(ApiSourcePanel, {
      props: {
        modelValue: [],
        metrics: [],
        document: { type: 'doc', content: [] },
        disabled: false,
      },
      global: { stubs: { teleport: true } },
    })
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '添加 API 数据源')
      ?.trigger('click')
    await flushPromises()
    const cancelBtn = wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '取消')
    expect(cancelBtn?.props('variant')).toBe('ghost')
    expect(cancelBtn?.props('intent')).toBe('neutral')
    await cancelBtn?.trigger('click')
    await flushPromises()
    const sourceModal = wrapper
      .findAllComponents(DtModal)
      .find((modal) => modal.props('title') === '添加 API 数据源')
    expect(sourceModal?.props('modelValue')).toBe(false)
    wrapper.unmount()
  })

  /** 验证编辑连接切为无认证时显式清空凭据且不带残留清除标记，保存期阻断关窗，删除确认按钮写明删除。 */
  it('ApiConnectionDialog 编辑切无认证清空凭据与残留标记，保存期阻止关窗，删除确认文案明确', async () => {
    const conn: ReportApiConnectionItem = {
      id: 'conn-1',
      code: 'mes_erp',
      name: '工厂 MES',
      description: null,
      base_url: 'https://mes.example.com',
      auth_type: 'bearer',
      auth_header_name: null,
      username: null,
      has_credential: true,
      headers: {},
      is_enabled: true,
      origin: 'database',
      row_version: 2,
      created_at: stamp,
      updated_at: stamp,
    }
    vi.spyOn(api, 'listReportApiConnections').mockResolvedValue([conn])
    /** 延迟完成更新请求的响应句柄。 */
    let finishUpdate: (value: ReportApiConnectionItem) => void = () => undefined
    const updateSpy = vi
      .spyOn(api, 'updateReportApiConnection')
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishUpdate = resolve
        }),
      )
    const deleteSpy = vi
      .spyOn(api, 'deleteReportApiConnection')
      .mockResolvedValue(undefined)

    const wrapper = mount(ApiConnectionDialog, {
      props: { modelValue: false },
      global: { stubs: { teleport: true } },
    })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()

    await wrapper.get('button[aria-label="编辑连接 工厂 MES"]').trigger('click')
    await flushPromises()
    wrapper
      .findAllComponents(DtInput)
      .find((input) => input.props('label') === 'Bearer Token')
      ?.vm.$emit('update:modelValue', 'stale-secret')
    wrapper
      .findAllComponents(DtCheckbox)
      .find((box) => box.props('label') === '清除已存凭据')
      ?.vm.$emit('update:modelValue', true)
    wrapper.getComponent(DtSelect).vm.$emit('update:modelValue', 'none')
    await flushPromises()

    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text().includes('保存连接'))
      ?.trigger('click')
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(true)
    finishUpdate({ ...conn, auth_type: 'none', has_credential: false })
    await flushPromises()

    expect(updateSpy).toHaveBeenCalledWith(
      'conn-1',
      expect.objectContaining({
        auth_type: 'none',
        credential: null,
        should_clear_credential: false,
      }),
    )
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(false)

    await wrapper.get('button[aria-label="删除连接 工厂 MES"]').trigger('click')
    expect(useConfirm().pending.value?.confirmText).toBe('删除')
    useConfirm().resolve(true)
    await flushPromises()
    expect(deleteSpy).toHaveBeenCalledWith('conn-1')
    wrapper.unmount()
  })
})

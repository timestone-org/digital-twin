/** @fileoverview 报告页面的列表、创建、轮询与权限门禁。 */
import { reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DtButton,
  DtPagination,
  DtInput,
  DtSelect,
  DtModal,
  useConfirm,
  useToast,
} from '@dt/ui'
import type {
  AuthUser,
  ReportRender,
  ReportTemplate,
  ReportTemplateSummary,
  ReportSchedule,
} from '@dt/contracts'
import * as api from '@/api/reports'
import * as downloads from '@/utils/downloadJson'
import ImportDialog from '@/pages/Reports/Templates/components/ImportDialog.vue'
import { BizError } from '@/api/client'
import Templates from '@/pages/Reports/Templates/index.vue'
import Renders from '@/pages/Reports/Renders/index.vue'
import Schedules from '@/pages/Reports/Schedules/index.vue'
import { RouterLink, useRoute } from 'vue-router'
import { useAuthStore } from '@/stores/auth'

const routing = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }))
vi.mock('vue-router', () => {
  const route = reactive<{
    path: string
    query: Record<string, string | undefined>
    params: Record<string, string>
  }>({
    path: '/reports',
    query: {},
    params: {},
  })
  return {
    useRouter: () => routing,
    useRoute: () => route,
    RouterLink: { props: ['to'], template: '<a><slot /></a>' },
  }
})
const stamp = '2026-08-01T00:00:00.000Z'
function summary(): ReportTemplateSummary {
  return {
    id: 'r1',
    code: 'energy',
    name: '能耗月报',
    description: null,
    granularity: 'month',
    is_enabled: true,
    row_version: 1,
    created_at: stamp,
    updated_at: stamp,
  }
}
function report(): ReportTemplate {
  return { ...summary(), doc_json: { type: 'doc' }, metrics: [], page_json: {} }
}
function job(status: ReportRender['status'] = 'pending'): ReportRender {
  return {
    id: 'j1',
    template_id: 'r1',
    schedule_id: null,
    period: '2026-08',
    granularity: 'month',
    timezone: 'Asia/Shanghai',
    kind: 'render',
    status,
    warnings: [],
    error: null,
    created_at: stamp,
    started_at: null,
    finished_at: null,
  }
}
function signIn(permissions: string[]): void {
  const user: AuthUser = {
    id: 'u1',
    username: 'user',
    email: '',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: stamp,
    updated_at: stamp,
    role: { id: 'role', name: 'reader', description: null, is_builtin: false },
    permissions,
    role_permissions: permissions,
    direct_permissions: [],
  }
  const auth = useAuthStore()
  auth.user = user
  auth.accessToken = 'test-token'
}
beforeEach(() => {
  Object.assign(useRoute().query, { render: undefined, template: undefined })
  vi.spyOn(api, 'listReportChoices').mockResolvedValue([summary()])
  setActivePinia(createPinia())
  signIn(['report:view'])
})
afterEach(() => {
  // 吐司队列是模块级单例，不清的话上一条用例的提示会漏进下一条的断言
  useToast().clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('报告页面', () => {
  it('模板搜索提交到服务端检索全部分页', async () => {
    vi.spyOn(api, 'listReports').mockResolvedValue({
      items: [],
      page: 1,
      size: 20,
      total: 0,
    })
    const wrapper = mount(Templates, { global: { stubs: { teleport: true } } })
    await flushPromises()
    await wrapper.get('input[aria-label="搜索报告模板"]').setValue('年度报告')
    await flushPromises()
    expect(api.listReports).toHaveBeenLastCalledWith(1, 20, '年度报告')
    wrapper.unmount()
  })
  it('只读用户能看列表但没有创建入口', async () => {
    vi.spyOn(api, 'listReports').mockResolvedValue({
      items: [summary()],
      page: 1,
      size: 20,
      total: 40,
    })
    const wrapper = mount(Templates, { global: { stubs: { teleport: true } } })
    await flushPromises()
    expect(wrapper.text()).toContain('能耗月报')
    expect(wrapper.text()).not.toContain('新建模板')
    expect(wrapper.text()).not.toContain('导入 Word')
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '下一页')
      ?.trigger('click')
    await flushPromises()
    expect(api.listReports).toHaveBeenLastCalledWith(2, 20, undefined)
    wrapper.unmount()
  })
  it('创建模板后进入对应编辑页', async () => {
    signIn(['report:view', 'report:manage'])
    vi.spyOn(api, 'listReports').mockResolvedValue({
      items: [],
      page: 1,
      size: 20,
      total: 0,
    })
    vi.spyOn(api, 'createReport').mockResolvedValue(report())
    const wrapper = mount(Templates, { global: { stubs: { teleport: true } } })
    await flushPromises()
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '新建模板')
      ?.trigger('click')
    wrapper
      .findAllComponents(DtInput)
      .find((input) => input.props('label') === '报告名称')
      ?.vm.$emit('update:modelValue', '能耗月报')
    wrapper
      .findAllComponents(DtInput)
      .find((input) => input.props('label') === '模板编码')
      ?.vm.$emit('update:modelValue', 'energy')
    await flushPromises()
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '创建并编辑')
      ?.trigger('click')
    await flushPromises()
    expect(api.createReport).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'energy', name: '能耗月报' }),
    )
    expect(routing.push).toHaveBeenCalledWith('/reports/templates/r1')
    wrapper.unmount()
  })
  it('生成记录加载失败后可以重试并查看记录', async () => {
    vi.spyOn(api, 'listReportRenders')
      .mockRejectedValueOnce(new Error('暂时无法读取报告生成记录'))
      .mockResolvedValue({
        items: [job('succeeded')],
        next: null,
        has_more: false,
      })
    const wrapper = mount(Renders, { global: { stubs: { teleport: true } } })
    try {
      await flushPromises()
      expect(wrapper.text()).toContain('加载失败')
      await wrapper
        .findAll('button')
        .find((button) => button.text() === '重试')
        ?.trigger('click')
      await flushPromises()

      expect(wrapper.text()).toContain('能耗月报')
    } finally {
      wrapper.unmount()
    }
  })

  it('生成中自动刷新，卸载之后停止', async () => {
    vi.useFakeTimers()
    vi.spyOn(api, 'listReportRenders').mockResolvedValue({
      items: [job()],
      next: null,
      has_more: false,
    })
    const wrapper = mount(Renders, { global: { stubs: { teleport: true } } })
    await flushPromises()
    expect(wrapper.text()).toContain('排队中')
    await vi.advanceTimersByTimeAsync(2000)
    expect(api.listReportRenders).toHaveBeenCalledTimes(2)
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(2000)
    expect(api.listReportRenders).toHaveBeenCalledTimes(2)
  })
  it('定时规则显示真实的关闭状态', async () => {
    vi.spyOn(api, 'listReportSchedules').mockResolvedValue({
      items: [],
      page: 1,
      size: 20,
      total: 0,
    })
    vi.spyOn(api, 'listReports').mockResolvedValue({
      items: [summary()],
      page: 1,
      size: 20,
      total: 1,
    })
    vi.spyOn(api, 'reportRuntime').mockResolvedValue({
      is_schedule_enabled: false,
      timezone: 'Asia/Shanghai',
    })
    const wrapper = mount(Schedules, { global: { stubs: { teleport: true } } })
    await flushPromises()
    expect(wrapper.text()).toContain('总开关已关闭')
    expect(wrapper.text()).not.toContain('新建规则')
    wrapper.unmount()
  })
  it('生成记录使用游标分页器，并能返回上一页', async () => {
    vi.spyOn(api, 'listReportRenders').mockResolvedValue({
      items: [job('succeeded')],
      next: 'cursor',
      has_more: true,
    })
    const wrapper = mount(Renders, { global: { stubs: { teleport: true } } })
    await flushPromises()

    const pager = wrapper.findComponent(DtPagination)
    expect(pager.props()).toMatchObject({
      page: 1,
      cursor: { count: 1, hasNext: true },
    })

    pager.vm.$emit('update:page', 2)
    await flushPromises()
    expect(api.listReportRenders).toHaveBeenLastCalledWith(
      'cursor',
      undefined,
      expect.any(AbortSignal),
      20,
    )
    expect(pager.props('page')).toBe(2)

    pager.vm.$emit('update:page', 1)
    await flushPromises()
    expect(api.listReportRenders).toHaveBeenLastCalledWith(
      undefined,
      undefined,
      expect.any(AbortSignal),
      20,
    )
    expect(pager.props('page')).toBe(1)
    pager.vm.$emit('update:size', 50)
    await flushPromises()
    expect(api.listReportRenders).toHaveBeenLastCalledWith(
      undefined,
      undefined,
      expect.any(AbortSignal),
      50,
    )
    expect(api.listReportRenders).toHaveBeenCalledTimes(4)
    wrapper.unmount()
  })
})

it('定时规则能创建、停用和删除', async () => {
  signIn(['report:view', 'report:schedule'])
  const rule: ReportSchedule = {
    id: 's1',
    template_id: 'r1',
    name: '月报',
    granularity: 'month',
    delay_hours: 24,
    is_enabled: true,
    row_version: 1,
    last_run_period: null,
    created_at: stamp,
    updated_at: stamp,
  }
  vi.spyOn(api, 'listReportSchedules').mockResolvedValue({
    items: [rule],
    page: 1,
    size: 20,
    total: 1,
  })
  vi.spyOn(api, 'listReports').mockResolvedValue({
    items: [summary()],
    page: 1,
    size: 20,
    total: 1,
  })
  vi.spyOn(api, 'reportRuntime').mockResolvedValue({
    is_schedule_enabled: true,
    timezone: 'UTC',
  })
  vi.spyOn(api, 'createReportSchedule').mockResolvedValue(rule)
  vi.spyOn(api, 'saveReportSchedule').mockResolvedValue({
    ...rule,
    is_enabled: false,
    row_version: 2,
  })
  vi.spyOn(api, 'deleteReportSchedule').mockResolvedValue({
    code: 0,
    message: 'ok',
    trace_id: 'trace',
    data: null,
  })
  const wrapper = mount(Schedules, { global: { stubs: { teleport: true } } })
  await flushPromises()
  async function click(label: string): Promise<void> {
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === label)
      ?.trigger('click')
    await flushPromises()
  }
  await click('新建规则')
  wrapper
    .findAllComponents(DtInput)
    .find((input) => input.props('label') === '规则名称')
    ?.vm.$emit('update:modelValue', '月报')
  wrapper
    .findAllComponents(DtInput)
    .find((input) => input.props('label') === '期末延迟小时数')
    ?.vm.$emit('update:modelValue', '12')
  wrapper
    .findAllComponents(DtSelect)
    .find((select) => select.props('label') === '报告模板')
    ?.vm.$emit('update:modelValue', 'r1')
  await flushPromises()
  await click('创建规则')
  expect(api.createReportSchedule).toHaveBeenCalledWith(
    expect.objectContaining({ template_id: 'r1', delay_hours: 12 }),
  )
  await click('停用')
  expect(api.saveReportSchedule).toHaveBeenCalledWith(
    's1',
    expect.objectContaining({ is_enabled: false, expected_version: 1 }),
  )
  await click('删除')
  useConfirm().resolve(true)
  await flushPromises()
  expect(api.deleteReportSchedule).toHaveBeenCalledWith('s1')
  wrapper.unmount()
})

describe('定时规则创建提交', () => {
  async function openCreate() {
    signIn(['report:view', 'report:schedule'])
    vi.spyOn(api, 'listReportSchedules').mockResolvedValue({
      items: [],
      page: 1,
      size: 20,
      total: 0,
    })
    vi.spyOn(api, 'reportRuntime').mockResolvedValue({
      is_schedule_enabled: false,
      timezone: 'UTC',
    })
    const wrapper = mount(Schedules, { global: { stubs: { teleport: true } } })
    await flushPromises()
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '新建规则')
      ?.trigger('click')
    const modal = wrapper.findComponent(DtModal)
    modal
      .findAllComponents(DtInput)
      .find((input) => input.props('label') === '规则名称')
      ?.vm.$emit('update:modelValue', '月报')
    modal.findComponent(DtSelect).vm.$emit('update:modelValue', 'r1')
    await flushPromises()
    const submit = () => {
      const button = modal
        .findAllComponents(DtButton)
        .find((item) => item.text() === '创建规则')
      if (!button) throw new Error('缺少创建规则按钮')
      return button
    }
    return { wrapper, modal, submit }
  }

  it('请求未完成时只提交一次，按钮显示忙碌；成功关闭并刷新', async () => {
    let finish: (() => void) | undefined
    const request = vi.spyOn(api, 'createReportSchedule').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              id: 's1',
              template_id: 'r1',
              name: '月报',
              granularity: 'month',
              delay_hours: 24,
              is_enabled: true,
              row_version: 1,
              last_run_period: null,
              created_at: stamp,
              updated_at: stamp,
            })
        }),
    )
    const { wrapper, modal, submit } = await openCreate()
    try {
      submit().vm.$emit('click', new MouseEvent('click'))
      submit().vm.$emit('click', new MouseEvent('click'))
      await flushPromises()
      expect(request).toHaveBeenCalledTimes(1)
      expect(submit().props('loading')).toBe(true)
      expect(submit().attributes('disabled')).toBeDefined()
      modal.vm.$emit('update:modelValue', false)
      await flushPromises()
      expect(modal.props('modelValue')).toBe(true)
      expect(modal.findComponent(DtInput).props('disabled')).toBe(true)
      finish?.()
      await flushPromises()
      expect(modal.props('modelValue')).toBe(false)
      expect(api.listReportSchedules).toHaveBeenCalledTimes(2)
    } finally {
      finish?.()
      await flushPromises()
      wrapper.unmount()
    }
  })

  it('失败信息在弹窗内可见并可重试，关闭再打开清除旧错误', async () => {
    const request = vi
      .spyOn(api, 'createReportSchedule')
      .mockRejectedValue(new BizError(41302, '规则名称重复', 409, 'trace'))
    const { wrapper, modal, submit } = await openCreate()
    try {
      await submit().trigger('click')
      await flushPromises()
      expect(modal.text()).toContain('规则名称重复')
      expect(modal.props('modelValue')).toBe(true)
      expect(submit().props('loading')).toBe(false)
      await submit().trigger('click')
      await flushPromises()
      expect(request).toHaveBeenCalledTimes(2)
      modal.vm.$emit('update:modelValue', false)
      await wrapper
        .findAllComponents(DtButton)
        .find((button) => button.text() === '新建规则')
        ?.trigger('click')
      expect(modal.text()).not.toContain('规则名称重复')
      expect(modal.findComponent(DtInput).props('modelValue')).toBe('月报')
    } finally {
      wrapper.unmount()
    }
  })
})

it('模板删除经过确认，创建失败和模态关闭可恢复', async () => {
  signIn(['report:view', 'report:manage'])
  vi.spyOn(api, 'listReports').mockResolvedValue({
    items: [summary()],
    page: 1,
    size: 20,
    total: 1,
  })
  vi.spyOn(api, 'deleteReport').mockResolvedValue({
    code: 0,
    message: 'ok',
    trace_id: 'trace',
    data: null,
  })
  vi.spyOn(api, 'createReport').mockRejectedValue(
    new BizError(41302, '编码重复', 409, 'trace'),
  )
  const wrapper = mount(Templates, { global: { stubs: { teleport: true } } })
  await flushPromises()
  async function click(label: string): Promise<void> {
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === label)
      ?.trigger('click')
    await flushPromises()
  }
  await click('删除')
  useConfirm().resolve(false)
  await flushPromises()
  expect(api.deleteReport).not.toHaveBeenCalled()
  await click('删除')
  useConfirm().resolve(true)
  await flushPromises()
  expect(api.deleteReport).toHaveBeenCalledWith('r1')
  await click('新建模板')
  for (const input of wrapper.findAllComponents(DtInput))
    input.vm.$emit('update:modelValue', 'energy')
  await flushPromises()
  await click('创建并编辑')
  expect(wrapper.text()).toContain('编码重复')
  wrapper
    .findAllComponents(DtModal)
    .find((modal) => modal.props('title') === '新建报告模板')
    ?.vm.$emit('update:modelValue', false)
  await click('导入 Word')
  expect(wrapper.text()).toContain('从 Word 导入报告模板')
  wrapper.findComponent(ImportDialog).vm.$emit('created', report())
  wrapper.findComponent(ImportDialog).vm.$emit('update:modelValue', false)
  expect(routing.push).toHaveBeenCalledWith('/reports/templates/r1')
  wrapper.unmount()
})

it('生成记录显示警告并把真实文件交给下载器', async () => {
  signIn(['report:view', 'report:render'])
  const blob = new Blob(['document'])
  vi.spyOn(api, 'listReportRenders').mockResolvedValue({
    items: [{ ...job('succeeded'), warnings: ['数据已截断'] }],
    next: null,
    has_more: false,
  })
  vi.spyOn(api, 'downloadReport').mockResolvedValue(blob)
  vi.spyOn(downloads, 'downloadBytes').mockImplementation(() => undefined)
  const wrapper = mount(Renders, { global: { stubs: { teleport: true } } })
  await flushPromises()
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '下载 Word')
    ?.trigger('click')
  await flushPromises()
  // 文件名用模板名与报告期，几份下下来分得清
  expect(downloads.downloadBytes).toHaveBeenCalledWith(
    blob,
    '能耗月报-2026-08.docx',
  )
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '1 条提示')
    ?.trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('数据已截断')
  wrapper.findComponent(DtModal).vm.$emit('update:modelValue', false)
  vi.mocked(api.downloadReport).mockRejectedValue(
    new BizError(41304, '产物不可用', 409, 'trace'),
  )
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '下载 Word')
    ?.trigger('click')
  await flushPromises()
  // ⚠ 一个产物下不下来只是一条提示：整张列表不许被换成「加载失败」
  expect(
    useToast().toasts.value.some((item) => item.message.includes('产物不可用')),
  ).toBe(true)
  expect(wrapper.text()).not.toContain('加载失败')
  expect(
    wrapper
      .findAllComponents(DtButton)
      .some((button) => button.text() === '下载 Word'),
  ).toBe(true)
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '刷新')
    ?.trigger('click')
  await flushPromises()
  wrapper.unmount()
})

it('取消报告下载会中止连接，迟到的原件不会被保存', async () => {
  signIn(['report:view', 'report:render'])
  vi.spyOn(api, 'listReportRenders').mockResolvedValue({
    items: [job('succeeded')],
    next: null,
    has_more: false,
  })
  let finish: (value: Blob) => void = () => undefined
  const request = vi.spyOn(api, 'downloadReport').mockImplementation(
    () =>
      new Promise<Blob>((done) => {
        finish = done
      }),
  )
  const save = vi
    .spyOn(downloads, 'downloadBytes')
    .mockImplementation(() => undefined)
  const wrapper = mount(Renders, { global: { stubs: { teleport: true } } })
  await flushPromises()
  const click = async (label: string) => {
    const button = wrapper
      .findAllComponents(DtButton)
      .find((item) => item.text() === label)
    if (!button) throw new Error('缺少按钮 ' + label)
    await button.trigger('click')
  }
  await click('下载 Word')
  const signal = request.mock.calls[0]?.[1]
  await click('取消下载')
  expect(signal?.aborted).toBe(true)
  finish(new Blob(['late']))
  await flushPromises()
  expect(save).not.toHaveBeenCalled()
  wrapper.unmount()
})

describe('定时规则列表的呈现', () => {
  const rule: ReportSchedule = {
    id: 's1',
    template_id: 'r1',
    name: '审计月报定时',
    granularity: 'month',
    delay_hours: 24,
    is_enabled: true,
    row_version: 1,
    last_run_period: null,
    created_at: stamp,
    updated_at: stamp,
  }

  function mockList(items: ReportSchedule[] = [rule]): void {
    signIn(['report:view', 'report:schedule'])
    vi.spyOn(api, 'listReportSchedules').mockResolvedValue({
      items,
      page: 1,
      size: 20,
      total: items.length,
    })
  }

  it('⚠ 每条规则说出生成哪个模板，周期写中文不露英文代码', async () => {
    mockList()
    vi.spyOn(api, 'reportRuntime').mockResolvedValue({
      is_schedule_enabled: true,
      timezone: 'UTC',
    })
    const wrapper = mount(Schedules, { global: { stubs: { teleport: true } } })
    await flushPromises()
    expect(wrapper.text()).toContain('能耗月报')
    expect(wrapper.text()).toContain('月报')
    expect(wrapper.text()).not.toContain('month')
    wrapper.unmount()
  })

  it('⚠ 运行开关取不到时模板目录照样可用', async () => {
    mockList([])
    vi.spyOn(api, 'reportRuntime').mockRejectedValue(new Error('boom'))
    const wrapper = mount(Schedules, { global: { stubs: { teleport: true } } })
    await flushPromises()
    expect(wrapper.text()).toContain('请求失败')
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '新建规则')
      ?.trigger('click')
    await flushPromises()
    const select = wrapper
      .findAllComponents(DtSelect)
      .find((item) => item.props('label') === '报告模板')
    expect(JSON.stringify(select?.props('options'))).toContain('能耗月报')
    wrapper.unmount()
  })

  it('建完一条再点「新建规则」是一张空白表单', async () => {
    mockList()
    vi.spyOn(api, 'reportRuntime').mockResolvedValue({
      is_schedule_enabled: true,
      timezone: 'UTC',
    })
    vi.spyOn(api, 'createReportSchedule').mockResolvedValue(rule)
    const wrapper = mount(Schedules, { global: { stubs: { teleport: true } } })
    await flushPromises()
    const click = async (label: string) => {
      await wrapper
        .findAllComponents(DtButton)
        .find((button) => button.text() === label)
        ?.trigger('click')
      await flushPromises()
    }
    const input = (label: string) =>
      wrapper
        .findAllComponents(DtInput)
        .find((item) => item.props('label') === label)
    await click('新建规则')
    input('规则名称')?.vm.$emit('update:modelValue', '审计月报定时')
    wrapper
      .findAllComponents(DtSelect)
      .find((select) => select.props('label') === '报告模板')
      ?.vm.$emit('update:modelValue', 'r1')
    await flushPromises()
    await click('创建规则')
    expect(api.createReportSchedule).toHaveBeenCalledTimes(1)
    await click('新建规则')
    expect(input('规则名称')?.props('modelValue')).toBe('')
    expect(
      wrapper
        .findAllComponents(DtSelect)
        .find((select) => select.props('label') === '报告模板')
        ?.props('modelValue'),
    ).toBe('')
    wrapper.unmount()
  })
})

it('⚠ 模板编码不合规时就地说在那一格，不发请求', async () => {
  signIn(['report:view', 'report:manage'])
  vi.spyOn(api, 'listReports').mockResolvedValue({
    items: [],
    page: 1,
    size: 20,
    total: 0,
  })
  const createReport = vi.spyOn(api, 'createReport')
  const wrapper = mount(Templates, { global: { stubs: { teleport: true } } })
  await flushPromises()
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '新建模板')
    ?.trigger('click')
  await flushPromises()
  const input = (label: string) =>
    wrapper
      .findAllComponents(DtInput)
      .find((item) => item.props('label') === label)
  input('报告名称')?.vm.$emit('update:modelValue', '月报')
  input('模板编码')?.vm.$emit('update:modelValue', '1bad code')
  await flushPromises()
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '创建并编辑')
    ?.trigger('click')
  await flushPromises()
  expect(createReport).not.toHaveBeenCalled()
  expect(input('模板编码')?.props('error')).toBeTruthy()
  wrapper.unmount()
})

it('没有提示也没有错误的记录不摆一颗「0 条提示」按钮', async () => {
  signIn(['report:view', 'report:render'])
  vi.spyOn(api, 'listReportRenders').mockResolvedValue({
    items: [job('succeeded')],
    next: null,
    has_more: false,
  })
  const wrapper = mount(Renders, { global: { stubs: { teleport: true } } })
  await flushPromises()
  expect(wrapper.text()).toContain('无提示')
  expect(
    wrapper
      .findAllComponents(DtButton)
      .some((button) => button.text() === '0 条提示'),
  ).toBe(false)
  wrapper.unmount()
})

it('只读取刚提交的任务，跟踪直到显示该任务的失败原因', async () => {
  vi.useFakeTimers()
  Object.assign(useRoute().query, { render: 'j2' })
  const other = vi.spyOn(api, 'listReportRenders').mockResolvedValue({
    items: [job('succeeded')],
    next: null,
    has_more: false,
  })
  const details = vi
    .spyOn(api, 'getReportRender')
    .mockResolvedValueOnce({ ...job(), id: 'j2', period: '2026-09' })
    .mockResolvedValue({
      ...job('failed'),
      id: 'j2',
      period: '2026-09',
      error: '报告取数失败',
    })
  const wrapper = mount(Renders, { global: { stubs: { teleport: true } } })
  try {
    await flushPromises()
    expect(wrapper.text()).toContain('排队中')
    expect(wrapper.text()).toContain('查看全部记录')
    expect(wrapper.text()).not.toContain('2026-08')
    await vi.advanceTimersByTimeAsync(2000)
    expect(wrapper.text()).toContain('报告取数失败')
    expect(details).toHaveBeenLastCalledWith('j2', expect.any(AbortSignal))
    await vi.advanceTimersByTimeAsync(2000)
    expect(details).toHaveBeenCalledTimes(2)
    expect(other).not.toHaveBeenCalled()
  } finally {
    wrapper.unmount()
  }
})

it('按定时规则给出的模板筛选生成记录', async () => {
  Object.assign(useRoute().query, { template: 'r1' })
  const renders = vi.spyOn(api, 'listReportRenders').mockResolvedValue({
    items: [job('succeeded')],
    next: null,
    has_more: false,
  })
  const wrapper = mount(Renders, { global: { stubs: { teleport: true } } })
  try {
    await flushPromises()
    expect(renders).toHaveBeenCalledWith(
      undefined,
      'r1',
      expect.any(AbortSignal),
      20,
    )
    expect(wrapper.text()).toContain('查看全部记录')
  } finally {
    wrapper.unmount()
  }
})

it('定时规则的已生成报告期链接包含对应模板筛选', async () => {
  const rule: ReportSchedule = {
    id: 's2',
    template_id: 'r1',
    name: '指定报告',
    granularity: 'month',
    delay_hours: 24,
    is_enabled: true,
    row_version: 1,
    last_run_period: '2026-08',
    created_at: stamp,
    updated_at: stamp,
  }
  vi.spyOn(api, 'listReportSchedules').mockResolvedValue({
    items: [rule],
    page: 1,
    size: 20,
    total: 1,
  })
  vi.spyOn(api, 'reportRuntime').mockResolvedValue({
    is_schedule_enabled: true,
    timezone: 'UTC',
  })
  const wrapper = mount(Schedules, { global: { stubs: { teleport: true } } })
  try {
    await flushPromises()
    const link = wrapper
      .findAllComponents(RouterLink)
      .find((item) => item.text() === '2026-08')
    expect(link?.props('to')).toEqual({
      path: '/reports/renders',
      query: { template: 'r1' },
    })
  } finally {
    wrapper.unmount()
  }
})

it('切换任务时丢弃旧详情回执', async () => {
  Object.assign(useRoute().query, { render: 'j1' })
  let respond: (row: ReportRender) => void = () => {
    throw new Error('任务请求未发出')
  }
  const pending = new Promise<ReportRender>((resolve) => {
    respond = resolve
  })
  const details = vi
    .spyOn(api, 'getReportRender')
    .mockReturnValueOnce(pending)
    .mockResolvedValue({ ...job('succeeded'), id: 'j2', period: '2026-09' })
  const wrapper = mount(Renders, { global: { stubs: { teleport: true } } })
  try {
    expect(details).toHaveBeenCalledWith('j1', expect.any(AbortSignal))
    Object.assign(useRoute().query, { render: 'j2' })
    await flushPromises()
    respond({ ...job('failed'), error: '上一任务失败' })
    await flushPromises()
    expect(wrapper.text()).toContain('2026-09')
    expect(wrapper.text()).not.toContain('上一任务失败')
  } finally {
    wrapper.unmount()
  }
})

it('没有模板时先创建模板，规则弹窗不可进入', async () => {
  signIn(['report:view', 'report:manage', 'report:schedule'])
  vi.mocked(api.listReportChoices).mockResolvedValue([])
  vi.spyOn(api, 'listReportSchedules').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    size: 20,
  })
  vi.spyOn(api, 'reportRuntime').mockResolvedValue({
    is_schedule_enabled: true,
    timezone: 'Asia/Shanghai',
  })
  const wrapper = mount(Schedules, { global: { stubs: { teleport: true } } })
  await flushPromises()
  expect(wrapper.text()).toContain('新建模板')
  expect(wrapper.text()).toContain('导入 Word')
  expect(wrapper.text()).not.toContain('新建规则')
  wrapper.unmount()
})

it('定时规则里补建模板后自动选中并保留规则草稿', async () => {
  signIn(['report:view', 'report:schedule', 'report:manage'])
  vi.spyOn(api, 'listReportSchedules').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    size: 20,
  })
  vi.spyOn(api, 'reportRuntime').mockResolvedValue({
    timezone: 'Asia/Shanghai',
    is_schedule_enabled: true,
  })
  vi.spyOn(api, 'createReport').mockResolvedValue({
    ...report(),
    id: 'new',
    name: '补建月报',
  })
  const wrapper = mount(Schedules, { global: { stubs: { teleport: true } } })
  await flushPromises()
  async function click(label: string) {
    const btn = wrapper
      .findAllComponents(DtButton)
      .find((item) => item.text() === label)
    if (!btn) throw new Error(label)
    await btn.trigger('click')
    await flushPromises()
  }
  function fill(label: string, value: string) {
    wrapper
      .findAllComponents(DtInput)
      .find((item) => item.props('label') === label)
      ?.vm.$emit('update:modelValue', value)
  }
  await click('新建规则')
  fill('规则名称', '留存草稿')
  fill('期末延迟小时数', '16')
  await click('新建模板')
  const createDialog = wrapper
    .findAllComponents(DtModal)
    .find((modal) => modal.props('title') === '新建报告模板')
  expect(createDialog?.props('dirty')).toBe(false)
  fill('报告名称', '补建月报')
  fill('模板编码', 'monthly')
  await flushPromises()
  expect(createDialog?.props('dirty')).toBe(true)
  await click('创建并选用')
  expect(wrapper.text()).toContain('补建月报')
  expect(wrapper.text()).toContain('首次调度')
  expect(wrapper.findAll('input').map((x) => x.element.value)).toEqual(
    expect.arrayContaining(['留存草稿', '16']),
  )
  wrapper.unmount()
})

it('生成记录支持在线预览 Word 并在失败时弹窗提示、关闭时释放状态', async () => {
  signIn(['report:view', 'report:render'])
  vi.spyOn(api, 'listReportRenders').mockResolvedValue({
    items: [job('succeeded')],
    next: null,
    has_more: false,
  })
  const preview = vi
    .spyOn(api, 'previewReportFile')
    .mockResolvedValueOnce(new Blob(['docx-bytes']))
    .mockRejectedValueOnce(new BizError(41304, '预览文件丢失', 409, 'trace'))
  const wrapper = mount(Renders, {
    global: {
      stubs: {
        teleport: true,
        ReportDocumentPreview: {
          props: ['blob', 'fitWidth'],
          template: '<div data-test="docx-preview">preview-ready</div>',
        },
      },
    },
  })
  await flushPromises()
  await wrapper.get('[aria-label="在线预览"]').trigger('click')
  await flushPromises()
  expect(preview).toHaveBeenCalledWith('j1', expect.any(AbortSignal))
  expect(wrapper.find('[data-test="docx-preview"]').exists()).toBe(true)

  await wrapper
    .findAllComponents(DtButton)
    .find((btn) => btn.text() === '关闭')
    ?.trigger('click')
  await flushPromises()
  expect(wrapper.find('[data-test="docx-preview"]').exists()).toBe(false)

  await wrapper.get('[aria-label="在线预览"]').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('预览文件丢失')
  wrapper.unmount()
})

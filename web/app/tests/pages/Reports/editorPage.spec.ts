/** @fileoverview 报告编辑页的加载竞态、默认报告期与主要操作接线。 */
import { reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { DtButton } from '@dt/ui'
import { useRoute } from 'vue-router'
import type { ReportTemplate } from '@dt/contracts'
import * as api from '@/api/reports'
import * as dataset from '@/api/dataset'
import EditorPage from '@/pages/Reports/Editor/index.vue'
import MetricPanel from '@/pages/Reports/Editor/components/MetricPanel.vue'
import PageDialog from '@/pages/Reports/Editor/components/PageDialog.vue'
import NodeDialog from '@/pages/Reports/Editor/components/NodeDialog.vue'
import TemplateSettingsCard from '@/pages/Reports/Editor/components/TemplateSettingsCard.vue'
import { BizError } from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import { activeSurface } from '@/features/ai/surfaces'

vi.mock('@/pages/Reports/Editor/components/ReportEditor.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'ReportEditorStub',
      props: { documentPreview: { type: Object, default: null } },
      /**
       * 初始化编辑器占位替身并暴露插槽方法。
       * @param _ 未使用的组件属性。
       * @param context 组件暴露上下文。
       */
      setup(_, { expose }) {
        expose({
          insert: vi.fn(),
          signatures: vi.fn(() => ({ 'content.0': 'signed' })),
        })
        return () => h('div', '报告正文编辑器')
      },
    }),
  }
})

const routing = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }))
vi.mock('vue-router', () => {
  const route = reactive({
    path: '/reports/templates/r1',
    params: { templateId: 'r1' },
    query: {},
  })
  return {
    useRoute: () => route,
    useRouter: () => routing,
    onBeforeRouteLeave: vi.fn(),
    onBeforeRouteUpdate: vi.fn(),
    RouterLink: { template: '<a><slot /></a>' },
  }
})
const stamp = '2026-08-01T00:00:00.000Z'
/**
 * 构造测试用报告模板详情。
 * @param id 模板标识。
 */
function template(id: string): ReportTemplate {
  return {
    id,
    code: id,
    name: `报告${id}`,
    description: null,
    granularity: 'month',
    is_enabled: true,
    row_version: 1,
    created_at: stamp,
    updated_at: stamp,
    doc_json: { type: 'doc', content: [{ type: 'paragraph' }] },
    metrics: [],
    page_json: {},
  }
}
/** 创建可手动控制的延时 Promise 对象。 */
function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
} {
  /** 延迟 Promise 的成功回调。 */
  let resolve: (value: T) => void = () => undefined
  /** 延迟 Promise 的失败回调。 */
  let reject: (reason: unknown) => void = () => undefined
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})
/** 验证新模板尚未加载完成时不会保存旧模板内容。 */
it('新模板尚未加载时不能保存旧模板内容', async () => {
  setupEditor()
  vi.spyOn(api, 'getReport').mockImplementation((id) =>
    id === 'r1'
      ? Promise.resolve(template('r1'))
      : new Promise(() => undefined),
  )
  vi.spyOn(api, 'saveReport').mockResolvedValue(template('r2'))
  const wrapper = mount(EditorPage, { global: { stubs: { teleport: true } } })
  await flushPromises()
  useRoute().params['templateId'] = 'r2'
  await flushPromises()
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '保存模板')
    ?.trigger('click')
  await flushPromises()
  expect(api.saveReport).not.toHaveBeenCalled()
  wrapper.unmount()
})

/**
 * 初始化编辑页测试环境、鉴权状态与默认接口桩。
 * @param permissions 当前登录用户的权限列表。
 */
function setupEditor(
  permissions = ['report:view', 'report:manage', 'report:render'],
): void {
  setActivePinia(createPinia())
  const auth = useAuthStore()
  auth.accessToken = 'token'
  auth.user = {
    id: 'u',
    username: 'user',
    email: '',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: stamp,
    updated_at: stamp,
    role: { id: 'r', name: 'admin', description: null, is_builtin: true },
    permissions,
    direct_permissions: [],
    role_permissions: permissions,
  }
  vi.spyOn(dataset, 'listDatasetTables').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    size: 200,
  })
  vi.spyOn(api, 'reportRuntime').mockResolvedValue({
    is_schedule_enabled: false,
    timezone: 'UTC',
  })
  useRoute().params['templateId'] = 'r1'
}

/** 验证可见权限决定保存与生成按钮的主操作样式层级。 */
it.each([
  {
    permissions: ['report:view', 'report:manage', 'report:render'],
    save: 'outline',
    generate: 'solid',
  },
  { permissions: ['report:view', 'report:manage'], save: 'solid' },
  { permissions: ['report:view', 'report:render'], generate: 'solid' },
])(
  '可见权限决定保存与生成的主操作层级（$permissions）',
  async ({ permissions, save, generate }) => {
    setupEditor(permissions)
    vi.spyOn(api, 'getReport').mockResolvedValue(template('r1'))
    const wrapper = mount(EditorPage, { global: { stubs: { teleport: true } } })
    try {
      await flushPromises()
      const buttons = wrapper.findAllComponents(DtButton)
      expect(
        buttons
          .find((button) => button.text() === '保存模板')
          ?.props('variant'),
      ).toBe(save)
      expect(
        buttons
          .find((button) => button.text() === '生成 Word')
          ?.props('variant'),
      ).toBe(generate)
    } finally {
      wrapper.unmount()
    }
  },
)

/** 验证加载模板时按业务时区初始化当前报告期并随周期更新。 */
it('加载模板时按业务时区初始化当前报告期', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T00:30:00Z'))
  setupEditor()
  vi.mocked(api.reportRuntime).mockResolvedValue({
    is_schedule_enabled: false,
    timezone: 'America/Los_Angeles',
  })
  vi.spyOn(api, 'getReport').mockResolvedValue(template('r1'))

  const wrapper = mount(EditorPage, { global: { stubs: { teleport: true } } })
  await flushPromises()

  expect(wrapper.get('[role="separator"]').attributes('aria-label')).toContain(
    '报告正文',
  )
  expect(
    wrapper.get<HTMLInputElement>('input[aria-label="报告期"]').element.value,
  ).toBe('2025-12')
  wrapper
    .findComponent(TemplateSettingsCard)
    .vm.$emit('update:granularity', 'year')
  await flushPromises()
  expect(
    wrapper.get<HTMLInputElement>('input[aria-label="报告期"]').element.value,
  ).toBe('2025')
  wrapper.unmount()
})

/** 验证通过助手修改周期后报告期按新周期重新计算。 */
it('⚠ 助手改周期时报告期跟着按新周期重算，与界面上改一致', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T00:30:00Z'))
  setupEditor()
  vi.mocked(api.reportRuntime).mockResolvedValue({
    is_schedule_enabled: false,
    timezone: 'America/Los_Angeles',
  })
  vi.spyOn(api, 'getReport').mockResolvedValue(template('r1'))
  const wrapper = mount(EditorPage, { global: { stubs: { teleport: true } } })
  await flushPromises()
  await activeSurface()?.run({
    call_id: 'call-1',
    name: 'report.set_template',
    arguments: { granularity: 'year' },
  })
  await flushPromises()
  expect(
    wrapper.get<HTMLInputElement>('input[aria-label="报告期"]').element.value,
  ).toBe('2025')
  wrapper.unmount()
})

/** 验证业务时区读取失败时仍挂载模板并提示手动填写报告期。 */
it('业务时区读取失败时仍挂载模板并提示手动填写', async () => {
  setupEditor()
  vi.spyOn(api, 'getReport').mockResolvedValue(template('r1'))
  const runtime = deferred<Awaited<ReturnType<typeof api.reportRuntime>>>()
  vi.mocked(api.reportRuntime).mockImplementation(() => runtime.promise)

  const wrapper = mount(EditorPage, { global: { stubs: { teleport: true } } })
  await flushPromises()
  await wrapper
    .get<HTMLInputElement>('input[aria-label="报告期"]')
    .setValue('2025-03')
  runtime.reject(new Error('运行时不可用'))
  await flushPromises()

  expect(wrapper.text()).toContain('报告正文编辑器')
  expect(wrapper.text()).toContain('未能读取业务时区，请手动填写报告期')
  expect(
    wrapper.get<HTMLInputElement>('input[aria-label="报告期"]').element.value,
  ).toBe('2025-03')
  wrapper.unmount()
})

/** 验证业务时区晚到响应不会覆盖用户已手填的历史报告期。 */
it('业务时区晚到时不覆盖用户手填的历史报告期', async () => {
  setupEditor()
  vi.spyOn(api, 'getReport').mockResolvedValue(template('r1'))
  const runtime = deferred<Awaited<ReturnType<typeof api.reportRuntime>>>()
  vi.mocked(api.reportRuntime).mockImplementation(() => runtime.promise)

  const wrapper = mount(EditorPage, { global: { stubs: { teleport: true } } })
  await flushPromises()
  await wrapper
    .get<HTMLInputElement>('input[aria-label="报告期"]')
    .setValue('2025-03')
  runtime.resolve({ is_schedule_enabled: false, timezone: 'UTC' })
  await flushPromises()

  expect(
    wrapper.get<HTMLInputElement>('input[aria-label="报告期"]').element.value,
  ).toBe('2025-03')
  wrapper.unmount()
})

/** 验证切换模板后丢弃旧模板晚到的业务时区响应。 */
it('切换模板后丢弃旧模板晚到的业务时区', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T00:30:00Z'))
  setupEditor()
  const first = deferred<Awaited<ReturnType<typeof api.reportRuntime>>>()
  const second = deferred<Awaited<ReturnType<typeof api.reportRuntime>>>()
  vi.mocked(api.reportRuntime)
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(() => second.promise)
  vi.spyOn(api, 'getReport').mockImplementation((templateId) =>
    Promise.resolve(template(templateId)),
  )

  const wrapper = mount(EditorPage, { global: { stubs: { teleport: true } } })
  await flushPromises()
  useRoute().params['templateId'] = 'r2'
  await flushPromises()
  second.resolve({ is_schedule_enabled: false, timezone: 'UTC' })
  await flushPromises()
  expect(
    wrapper.get<HTMLInputElement>('input[aria-label="报告期"]').element.value,
  ).toBe('2026-01')

  first.resolve({
    is_schedule_enabled: false,
    timezone: 'America/Los_Angeles',
  })
  await flushPromises()
  expect(
    wrapper.get<HTMLInputElement>('input[aria-label="报告期"]').element.value,
  ).toBe('2026-01')
  wrapper.unmount()
})

/** 验证编辑页保存、试算、生成及配置变更的完整交互接线。 */
it('保存、试算、生成及配置修改走完整页面接线', async () => {
  setupEditor()
  vi.spyOn(api, 'getReport').mockResolvedValue(template('r1'))
  vi.spyOn(api, 'saveReport').mockResolvedValue({
    ...template('r1'),
    row_version: 2,
  })
  vi.spyOn(api, 'previewReport').mockResolvedValue({
    is_valid: true,
    period: '2026-08',
    timezone: 'UTC',
    metrics: [],
    nodes: {},
    warnings: [],
  })
  vi.spyOn(api, 'generateReport').mockResolvedValue({
    id: 'j1',
    template_id: 'r1',
    schedule_id: null,
    period: '2026-08',
    granularity: 'month',
    timezone: 'UTC',
    kind: 'render',
    status: 'pending',
    warnings: [],
    error: null,
    created_at: stamp,
    started_at: null,
    finished_at: null,
  })
  const wrapper = mount(EditorPage, { global: { stubs: { teleport: true } } })
  await flushPromises()
  /**
   * 点击页面上指定文案的按钮并等待异步更新。
   * @param label 按钮显示文案。
   */
  async function click(label: string): Promise<void> {
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === label)
      ?.trigger('click')
    await flushPromises()
  }
  await click('保存模板')
  expect(api.saveReport).toHaveBeenCalledWith(
    'r1',
    expect.objectContaining({ expected_version: 1 }),
  )
  await wrapper.find('input[aria-label="报告期"]').setValue('2026-08')
  await click('试算')
  expect(wrapper.text()).toContain('报告期 2026-08')
  expect(
    wrapper
      .findComponent({ name: 'ReportEditorStub' })
      .props('documentPreview'),
  ).toMatchObject({
    period: '2026-08',
    signatures: { 'content.0': 'signed' },
  })
  expect(wrapper.text()).toContain('纸面已载入 2026-08 试算数据')
  await click('生成 Word')
  expect(api.generateReport).toHaveBeenCalledWith('r1', '2026-08')
  expect(routing.push).toHaveBeenCalledWith({
    path: '/reports/renders',
    query: { render: 'j1' },
  })
  wrapper
    .findComponent(TemplateSettingsCard)
    .vm.$emit('update:granularity', 'year')
  wrapper.findComponent(TemplateSettingsCard).vm.$emit('update:enabled', false)
  wrapper
    .findComponent(MetricPanel)
    .vm.$emit('update:modelValue', [{ name: '能耗', mode: 'expr', expr: '20' }])
  await click('配置纸张、页眉页脚与水印')
  wrapper.findComponent(PageDialog).vm.$emit('save', { header: '新页眉' })
  wrapper.findComponent(PageDialog).vm.$emit('update:modelValue', false)
  await click('从以上来源插入图表或表格')
  wrapper
    .findComponent(NodeDialog)
    .vm.$emit('insert', { type: 'metricRef', attrs: { expr: '{能耗}' } })
  wrapper.findComponent(NodeDialog).vm.$emit('update:modelValue', false)
  vi.mocked(api.saveReport).mockRejectedValue(
    new BizError(41302, '版本冲突', 409, 'trace'),
  )
  await click('保存模板')
  expect(wrapper.text()).toContain('版本冲突')
  expect(api.saveReport).toHaveBeenLastCalledWith(
    'r1',
    expect.objectContaining({
      expected_version: 2,
      granularity: 'year',
      page_json: { header: '新页眉' },
    }),
  )
  vi.mocked(api.previewReport).mockRejectedValue(
    new BizError(51301, '试算超时', 504, 'trace'),
  )
  await click('试算')
  expect(wrapper.text()).toContain('试算超时')
  vi.mocked(api.generateReport).mockRejectedValue(
    new BizError(41305, '队列繁忙', 429, 'trace'),
  )
  vi.mocked(api.saveReport).mockResolvedValue({
    ...template('r1'),
    row_version: 3,
  })
  await click('保存并生成')
  expect(wrapper.text()).toContain('队列繁忙')
  wrapper.unmount()
})

/** 验证修改报告期后保留试算明细并标记为待更新。 */
it('修改报告期后将旧试算标记为失效', async () => {
  setupEditor()
  vi.spyOn(api, 'getReport').mockResolvedValue(template('r1'))
  vi.spyOn(api, 'previewReport').mockResolvedValue({
    is_valid: true,
    period: '2026-08',
    timezone: 'UTC',
    metrics: [{ name: '旧指标', value: '20' }],
    nodes: {},
    warnings: [],
  })
  const wrapper = mount(EditorPage, { global: { stubs: { teleport: true } } })
  await flushPromises()
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '试算')
    ?.trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('旧指标')
  await wrapper.get('input[aria-label="报告期"]').setValue('2026-09')
  expect(wrapper.text()).toContain('旧指标')
  expect(wrapper.get('header').text()).toContain('草稿已变更，试算数据待更新')
  wrapper.unmount()
})

/** 验证存在未保存修改时必须先保存成功才发起生成。 */
it('未保存的修改必须保存成功后才能生成', async () => {
  setupEditor()
  vi.spyOn(api, 'getReport').mockResolvedValue(template('r1'))
  vi.spyOn(api, 'saveReport').mockRejectedValue(
    new BizError(41302, '版本冲突', 409, 'trace'),
  )
  vi.spyOn(api, 'generateReport').mockRejectedValue(new Error('不应生成'))
  const wrapper = mount(EditorPage, { global: { stubs: { teleport: true } } })
  await flushPromises()
  wrapper.findComponent(TemplateSettingsCard).vm.$emit('update:name', '新月报')
  await flushPromises()
  await wrapper
    .findAllComponents(DtButton)
    .find((button) => button.text() === '保存并生成')
    ?.trigger('click')
  await flushPromises()
  expect(api.saveReport).toHaveBeenCalledWith(
    'r1',
    expect.objectContaining({ name: '新月报' }),
  )
  expect(api.generateReport).not.toHaveBeenCalled()
  expect(wrapper.text()).toContain('版本冲突')
  wrapper.unmount()
})

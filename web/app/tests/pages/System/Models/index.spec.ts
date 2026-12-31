/** @fileoverview 模型管理页面的行为测试。 */
import { reactive } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { DtConfirmHost, DtToastHost, useConfirm, useToast } from '@dt/ui'
import type { LlmProvider, LlmProviderKind, LlmPurpose } from '@dt/contracts'

import * as assistant from '@/api/assistant'
import { BizError } from '@/api/client'
import * as knowledge from '@/api/knowledge'
import * as llm from '@/api/llmProviders'
import CodexAccountPanel from '@/pages/System/Models/components/CodexAccountPanel.vue'
import DeviceCodeCard from '@/pages/System/Models/components/DeviceCodeCard.vue'
import ProviderFormDialog from '@/pages/System/Models/components/ProviderFormDialog.vue'
import PurposeBoard from '@/pages/System/Models/components/PurposeBoard.vue'
import ModelsPage from '@/pages/System/Models/index.vue'
import { useAuthStore } from '@/stores/auth'

const routing = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }))
vi.mock('vue-router', () => {
  const route = reactive<{
    path: string
    query: Record<string, string | undefined>
  }>({
    path: '/system/models',
    query: {},
  })
  return {
    useRouter: () => routing,
    useRoute: () => route,
    RouterLink: { props: ['to'], template: '<a><slot /></a>' },
  }
})

const VIEW = 'llm:view' // 模型目录查看权限码
const MANAGE = 'llm:manage' // 模型目录管理权限码

/**
 * 构造当前登录用户测试数据。
 * @param codes 授予的权限码列表
 */
function user(codes: string[]) {
  return {
    id: 'u1',
    username: 'admin',
    email: 'a@example.com',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    role: { id: 'r1', name: 'admin', description: null, is_builtin: true },
    direct_permission_count: 0,
    permissions: codes,
    role_permissions: codes,
  } as never
}

/**
 * 构造供应商测试数据。
 * @param over 需要覆盖的字段
 */
function provider(over: Partial<LlmProvider> = {}): LlmProvider {
  return {
    id: 'p1',
    name: '百炼',
    kind: 'openai_compat',
    base_url: 'https://endpoint/compatible-mode/v1',
    api_key_hint: '…1234',
    is_enabled: true,
    extra_body: null,
    options: null,
    models: [
      { name: 'qwen-plus', kind: 'chat', has_vision: true, dimensions: null },
    ],
    notes: '',
    assigned_purposes: [],
    updated_by: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 构造模型用途测试数据。
 * @param over 需要覆盖的字段
 */
function purpose(over: Partial<LlmPurpose> = {}): LlmPurpose {
  return {
    purpose: 'assistant.chat',
    label: '对话',
    description: '助手每一轮对话走的模型',
    kind: 'chat',
    consumer: 'assistant',
    is_vision_required: false,
    has_env_default: true,
    provider_id: null,
    provider_name: null,
    model_name: null,
    updated_at: null,
    ...over,
  }
}

/**
 * 构造助手能力响应测试数据。
 * @param models 可用模型列表
 */
function capability(models: unknown[]) {
  return {
    is_model_enabled: models.length > 0,
    skills: [],
    models,
    default_model_id: 'default',
    default_effort: 'medium',
    attachment_suffixes: [],
  } as never
}

// 订阅型供应商形态定义
const CODEX_KIND: LlmProviderKind = {
  code: 'codex_oauth',
  label: 'Codex 订阅',
  description: '登录一次',
  is_endpoint_required: false,
  is_login_required: true,
  model_kinds: ['chat'],
  consumers: ['assistant'],
  efforts: ['low', 'medium', 'high', 'xhigh'],
  rerank_dialects: [],
  presets: [],
}

// 兼容端点型供应商形态定义
const KIND: LlmProviderKind = {
  code: 'openai_compat',
  label: 'OpenAI 兼容端点',
  description: '填端点与密钥',
  is_endpoint_required: true,
  is_login_required: false,
  model_kinds: ['chat', 'embedding'],
  consumers: ['assistant', 'knowledge'],
  efforts: [],
  rerank_dialects: [],
  presets: [],
}

/**
 * 构造分页响应测试数据。
 * @param items 当前页数据项
 */
function page<T>(items: T[]) {
  return { items, page: 1, size: 200, total: items.length }
}

beforeEach(() => {
  setActivePinia(createPinia())
  Object.assign(useRoute().query, { purpose: undefined, baseId: undefined })
  routing.push.mockReset()
  localStorage.clear()
  vi.spyOn(llm, 'listProviders').mockResolvedValue(page([provider()]))
  vi.spyOn(llm, 'listKinds').mockResolvedValue([KIND])
  vi.spyOn(llm, 'listPurposes').mockResolvedValue([purpose()])
  vi.spyOn(assistant, 'probeCapability').mockResolvedValue(capability([]))
  vi.spyOn(llm, 'readCredential').mockResolvedValue(null)
  vi.spyOn(knowledge, 'readCapability').mockRejectedValue(new Error('502'))
  vi.spyOn(llm, 'readPointEmbeddingStatus').mockRejectedValue(new Error('502'))
})

enableAutoUnmount(afterEach)

afterEach(() => {
  useToast().clear()
  useConfirm().resolve(false)
  vi.restoreAllMocks()
})

/**
 * 以指定权限挂载模型管理页。
 * @param codes 当前用户的权限码列表
 */
async function render(codes: string[] = [VIEW, MANAGE]) {
  const auth = useAuthStore()
  auth.user = user(codes)
  auth.accessToken = 'token'
  const wrapper = mount(ModelsPage, { attachTo: document.body })
  await flushPromises()
  return wrapper
}

/**
 * 挂载模型管理页及确认、提示宿主组件。
 * @param codes 当前用户的权限码列表
 */
async function renderWithHosts(codes?: string[]) {
  const wrapper = await render(codes)
  mount(DtConfirmHost)
  mount(DtToastHost)
  await flushPromises()
  return wrapper
}

/**
 * 点击页面中可见且匹配的按钮。
 * @param wrapper 组件挂载包装器
 * @param label 按钮文案或无障碍标签
 */
async function click(
  wrapper: ReturnType<typeof mount>,
  label: string,
): Promise<void> {
  const button = wrapper
    .findAll('button')
    .find(
      (node) =>
        node.isVisible() &&
        (node.text() === label || node.attributes('aria-label') === label),
    )
  await button?.trigger('click')
  await flushPromises()
}

/**
 * 点击确认对话框中匹配文案的按钮。
 * @param text 按钮文本
 */
async function clickInConfirm(text: string): Promise<void> {
  const button = [
    ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
  ].find((node) => node.textContent?.trim() === text)
  button?.click()
  await flushPromises()
}

/** 测试模型管理页面主要交互与权限控制。 */
describe('模型管理页', () => {
  /** 验证页面展示供应商、模型和密钥脱敏尾号而不展示明文。 */
  it('列出供应商、登记的模型与密钥尾巴，永远没有明文', async () => {
    const wrapper = await render()
    expect(wrapper.text()).toContain('百炼')
    expect(wrapper.text()).toContain('qwen-plus')
    expect(wrapper.text()).toContain('…1234')
    expect(wrapper.text()).not.toContain('sk-')
  })

  /** 验证用途分配页签展示各用途及默认环境变量说明。 */
  it('用途那一栏列出每个用途，没分配的写清沿用环境变量', async () => {
    const wrapper = await render()
    const board = wrapper.findComponent(PurposeBoard)
    expect(board.isVisible()).toBe(false)
    await click(wrapper, '用途分配')
    expect(board.isVisible()).toBe(true)
    expect(wrapper.text()).toContain('对话')
    expect(wrapper.text()).toContain('使用服务端环境变量中的默认配置')
  })

  /** 验证目录未开启时提示对应服务配置项。 */
  it('目录没开时如实说，并指向那一格配置', async () => {
    vi.spyOn(llm, 'listProviders').mockRejectedValue(
      new BizError(52401, '本部署没开模型供应商目录', 503, 't'),
    )
    vi.spyOn(llm, 'listPurposes').mockRejectedValue(
      new BizError(52401, '本部署没开模型供应商目录', 503, 't'),
    )
    const wrapper = await render()
    expect(wrapper.text()).toContain('AI_LLM_PROVIDER_SECRET')
    expect(wrapper.text()).toContain('ai-server')
  })

  /** 验证助手或知识库未启用时当前生效页签展示缺席提示。 */
  it('助手没部署时「当前生效」那一栏如实缺席，整页照常', async () => {
    vi.spyOn(assistant, 'probeCapability').mockResolvedValue(null)
    const wrapper = await render()
    await click(wrapper, '当前生效')
    expect(wrapper.get('button[aria-label="百炼"]').isVisible()).toBe(false)
    expect(wrapper.text()).toContain('当前部署未启用 AI 助手')
    expect(wrapper.text()).toContain('当前部署未启用知识库')
    expect(wrapper.text()).toContain('百炼')
  })

  /** 验证删除供应商需要经过二次确认。 */
  it('删供应商要二次确认', async () => {
    const remove = vi.spyOn(llm, 'deleteProvider').mockResolvedValue(undefined)
    const wrapper = await renderWithHosts()
    await click(wrapper, '删除')
    expect(remove).not.toHaveBeenCalled()
    await clickInConfirm('删除')
    expect(remove).toHaveBeenCalledWith('p1')
  })

  /** 验证切换与删除供应商时详情与选中项保持同步。 */
  it('切换供应商时详情与操作对象同步，删除后回到仍存在的供应商', async () => {
    vi.spyOn(llm, 'listProviders')
      .mockResolvedValueOnce(
        page([
          provider(),
          provider({ id: 'p2', name: '备用端点', models: [] }),
        ]),
      )
      .mockResolvedValue(page([provider()]))
    const remove = vi.spyOn(llm, 'deleteProvider').mockResolvedValue(undefined)
    const wrapper = await renderWithHosts()
    await wrapper.get('button[aria-label="备用端点"]').trigger('click')
    expect(
      wrapper.get('button[aria-label="备用端点"]').attributes('aria-pressed'),
    ).toBe('true')
    expect(wrapper.text()).not.toContain('qwen-plus')
    expect(wrapper.text()).toContain('暂无已登记模型')
    await click(wrapper, '编辑')
    const form = wrapper.getComponent(ProviderFormDialog)
    expect(form.props('provider')?.id).toBe('p2')
    form.vm.$emit('update:modelValue', false)
    await flushPromises()
    await click(wrapper, '删除')
    await clickInConfirm('删除')
    expect(remove).toHaveBeenCalledWith('p2')
    expect(
      wrapper.get('button[aria-label="百炼"]').attributes('aria-pressed'),
    ).toBe('true')
    expect(wrapper.text()).toContain('qwen-plus')
  })

  /** 验证新建供应商后自动选中并在切换页签后保留选择。 */
  it('新建供应商后选中新记录，切换页签后仍保留选择', async () => {
    const created = provider({ id: 'p2', name: '新增端点' })
    vi.spyOn(llm, 'listProviders')
      .mockResolvedValueOnce(page([provider()]))
      .mockResolvedValue(page([provider(), created]))
    const wrapper = await render()
    await click(wrapper, '新建供应商')
    const form = wrapper.getComponent(ProviderFormDialog)
    form.vm.$emit('saved', '供应商已创建', created.id)
    form.vm.$emit('update:modelValue', false)
    await flushPromises()
    const choice = wrapper.get('button[aria-label="新增端点"]')
    expect(choice.attributes('aria-pressed')).toBe('true')
    await click(wrapper, '用途分配')
    expect(choice.isVisible()).toBe(false)
    await click(wrapper, '供应商')
    expect(choice.isVisible()).toBe(true)
    expect(choice.attributes('aria-pressed')).toBe('true')
  })

  /** 验证目录加载失败支持重试且空目录展示引导文案。 */
  it('目录加载失败时可以重试，空目录说明如何开始', async () => {
    vi.spyOn(llm, 'listProviders')
      .mockRejectedValueOnce(new Error('目录暂时不可用'))
      .mockRejectedValueOnce(new Error('目录暂时不可用'))
      .mockResolvedValue(page([]))
    const wrapper = await render()
    expect(wrapper.text()).toContain('加载失败')
    expect(wrapper.text()).toContain('选择一个供应商')
    await click(wrapper, '重试')
    await click(wrapper, '用途分配')
    await click(wrapper, '重试')
    expect(llm.listProviders).toHaveBeenCalledTimes(3)
    await click(wrapper, '供应商')
    expect(wrapper.text()).toContain('暂无供应商')
    expect(wrapper.text()).toContain('新建供应商后')
  })

  /** 验证刷新按钮重新加载列表且详情展示停用状态、备注与缺失密钥提示。 */
  it('左栏刷新按钮重拉供应商，详情展示备注与未配置密钥及停用状态', async () => {
    vi.spyOn(llm, 'listProviders').mockResolvedValue(
      page([
        provider({
          id: 'p1',
          name: '测试网关',
          is_enabled: false,
          api_key_hint: '',
          notes: '仅用于离线压测',
          models: [
            {
              name: 'embed-v1',
              kind: 'embedding',
              has_vision: false,
              dimensions: 1024,
            },
          ],
          assigned_purposes: ['assistant.chat'],
        }),
      ]),
    )
    vi.spyOn(llm, 'listPurposes').mockResolvedValue([
      purpose({ provider_id: 'p1', model_name: 'embed-v1' }),
    ])
    const wrapper = await render()
    expect(wrapper.text()).toContain('停用')
    expect(wrapper.text()).toContain('仅用于离线压测')
    expect(wrapper.text()).toContain('未配置')
    expect(wrapper.text()).toContain('1024 维')
    expect(wrapper.text()).toContain('对话')
    await click(wrapper, '刷新供应商列表')
    expect(llm.listProviders).toHaveBeenCalledTimes(2)
  })

  /** 验证初次加载供应商目录期间展示骨架屏。 */
  it('初次加载供应商目录时展示骨架屏', async () => {
    let resolveList!: (value: ReturnType<typeof page<LlmProvider>>) => void
    vi.spyOn(llm, 'listProviders').mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve
      }),
    )
    const auth = useAuthStore()
    auth.user = user([VIEW])
    auth.accessToken = 'token'
    const wrapper = mount(ModelsPage, { attachTo: document.body })
    await flushPromises()
    expect(wrapper.findAll('.dt-skeleton').length).toBeGreaterThan(0)
    resolveList(page([]))
    await flushPromises()
    expect(wrapper.text()).toContain('暂无供应商')
    expect(wrapper.text()).toContain('请从左侧选择供应商查看已登记模型')
  })

  /** 验证被用途引用的供应商不可删除并提示先调整用途分配。 */
  it('还被用途指着的供应商删不了，只告诉人先改用途', async () => {
    vi.spyOn(llm, 'listProviders').mockResolvedValue(
      page([provider({ assigned_purposes: ['assistant.chat'] })]),
    )
    const remove = vi.spyOn(llm, 'deleteProvider').mockResolvedValue(undefined)
    const wrapper = await renderWithHosts()
    await click(wrapper, '删除')
    expect(document.body.textContent).toContain('请先调整用途分配')
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull()
    expect(document.body.textContent).not.toContain('知道了')
    expect(remove).not.toHaveBeenCalled()
  })

  /** 验证点击新建按钮打开供应商表单弹窗。 */
  it('点新建就打开表单弹窗', async () => {
    const wrapper = await render()
    await click(wrapper, '新建供应商')
    expect(document.body.textContent).toContain('新建供应商')
    expect(document.body.textContent).toContain('端点地址')
  })

  /** 验证测试连接结果以提示消息展示。 */
  it('测试连接把结果作为一条反馈说出来', async () => {
    vi.spyOn(llm, 'probeProvider').mockResolvedValue({
      is_ok: true,
      message: '端点可用，自报 3 个模型',
      model_names: [],
    })
    const wrapper = await renderWithHosts()
    await click(wrapper, '测试连接')
    expect(document.body.textContent).toContain('端点可用')
  })

  /** 验证分配用途后刷新生效能力并展示新配置。 */
  it('改了一个用途之后重拉两侧的能力面', async () => {
    const assign = vi.spyOn(llm, 'assignPurpose').mockResolvedValue(
      purpose({
        provider_id: 'p1',
        provider_name: '百炼',
        model_name: 'qwen-plus',
      }),
    )
    const wrapper = await renderWithHosts()
    await click(wrapper, '用途分配')
    const board = wrapper.findComponent(PurposeBoard)
    board.vm.$emit('assign', 'assistant.chat', 'p1', 'qwen-plus')
    await flushPromises()
    expect(assign).toHaveBeenCalledWith('assistant.chat', {
      provider_id: 'p1',
      model_name: 'qwen-plus',
    })
    expect(assistant.probeCapability).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('当前：百炼 / qwen-plus')
  })

  /** 验证同一用途连续触发分配时仅发送一次请求。 */
  it('同一用途连点两下保存只发一次', async () => {
    const assign = vi
      .spyOn(llm, 'assignPurpose')
      .mockResolvedValue(
        purpose({ provider_id: 'p1', provider_name: '百炼', model_name: 'm' }),
      )
    const wrapper = await renderWithHosts()
    const board = wrapper.findComponent(PurposeBoard)
    board.vm.$emit('assign', 'assistant.chat', 'p1', 'm')
    board.vm.$emit('assign', 'assistant.chat', 'p1', 'm')
    await flushPromises()
    expect(assign).toHaveBeenCalledTimes(1)
  })

  /** 验证清除用途分配需二次确认，取消时不发请求，确认后刷新生效状态并恢复默认提示。 */
  it('清除用途分配后刷新生效状态', async () => {
    vi.spyOn(llm, 'listPurposes').mockResolvedValue([
      purpose({
        provider_id: 'p1',
        provider_name: '百炼',
        model_name: 'qwen-plus',
      }),
    ])
    const clear = vi.spyOn(llm, 'clearPurpose').mockResolvedValue(undefined)
    const wrapper = await renderWithHosts()
    await click(wrapper, '用途分配')
    const board = wrapper.getComponent(PurposeBoard)
    await board.get('button[aria-label="清除"]').trigger('click')
    await flushPromises()
    expect(clear).not.toHaveBeenCalled()
    await clickInConfirm('取消')
    expect(clear).not.toHaveBeenCalled()

    await board.get('button[aria-label="清除"]').trigger('click')
    await flushPromises()
    await clickInConfirm('清除')
    expect(clear).toHaveBeenCalledWith('assistant.chat')
    expect(assistant.probeCapability).toHaveBeenCalledTimes(2)
    expect(board.text()).toContain('使用服务端环境变量中的默认配置')
  })

  /** 验证同用途保存与清除共用并发锁，变更期间禁用清除并阻止并发冲突。 */
  it('同用途保存与清除共享并发锁，进行中禁用清除并阻断反向请求', async () => {
    vi.spyOn(llm, 'listPurposes').mockResolvedValue([
      purpose({
        provider_id: 'p1',
        provider_name: '百炼',
        model_name: 'qwen-plus',
      }),
    ])
    let settleAssign!: (row: LlmPurpose) => void
    const assignSpy = vi.spyOn(llm, 'assignPurpose').mockImplementation(
      () =>
        new Promise<LlmPurpose>((resolve) => {
          settleAssign = resolve
        }),
    )
    let settleClear!: () => void
    const clearSpy = vi.spyOn(llm, 'clearPurpose').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          settleClear = resolve
        }),
    )
    const wrapper = await renderWithHosts()
    await click(wrapper, '用途分配')
    const board = wrapper.getComponent(PurposeBoard)

    board.vm.$emit('assign', 'assistant.chat', 'p1', 'qwen-plus')
    await flushPromises()
    expect(
      board.get('button[aria-label="清除"]').attributes('disabled'),
    ).toBeDefined()
    board.vm.$emit('clear', 'assistant.chat')
    await flushPromises()
    expect(useConfirm().pending.value).toBeNull()
    expect(clearSpy).not.toHaveBeenCalled()

    settleAssign(
      purpose({
        provider_id: 'p1',
        provider_name: '百炼',
        model_name: 'qwen-plus',
      }),
    )
    await flushPromises()
    expect(
      board.get('button[aria-label="清除"]').attributes('disabled'),
    ).toBeUndefined()

    await board.get('button[aria-label="清除"]').trigger('click')
    await flushPromises()
    await clickInConfirm('清除')
    expect(clearSpy).toHaveBeenCalledTimes(1)
    board.vm.$emit('assign', 'assistant.chat', 'p1', 'qwen-plus')
    await flushPromises()
    expect(assignSpy).toHaveBeenCalledTimes(1)

    settleClear()
    await flushPromises()
  })

  /** 验证删除供应商在途期间重复触发不会弹出第二次确认或重发删除请求。 */
  it('删除供应商在途期间防重入，连续触发仅发一次请求', async () => {
    let settleRemove!: () => void
    const remove = vi.spyOn(llm, 'deleteProvider').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          settleRemove = resolve
        }),
    )
    const wrapper = await renderWithHosts()
    await click(wrapper, '删除')
    await clickInConfirm('删除')
    expect(remove).toHaveBeenCalledTimes(1)

    await click(wrapper, '删除')
    expect(useConfirm().pending.value).toBeNull()
    expect(remove).toHaveBeenCalledTimes(1)

    settleRemove()
    await flushPromises()
  })

  /** 验证订阅账号操作入口仅在存在订阅供应商且具备管理权限时展示。 */
  it('订阅账号那一节只在目录里真配了那一路且持 llm:manage 时出现', async () => {
    vi.spyOn(llm, 'listKinds').mockResolvedValue([KIND, CODEX_KIND])
    vi.spyOn(llm, 'listProviders').mockResolvedValue(
      page([provider({ id: 'p2', name: '我的 Codex', kind: 'codex_oauth' })]),
    )
    const withCode = await render([VIEW, MANAGE])
    expect(withCode.text()).toContain('登录账号')
    withCode.unmount()
    const without = await render([VIEW])
    expect(without.text()).not.toContain('登录账号')
  })

  /** 验证订阅登录仅在对应供应商详情可见且切换供应商后保留设备码。 */
  it('订阅登录只在所选供应商下可见，切换供应商后保留设备码', async () => {
    vi.spyOn(llm, 'listKinds').mockResolvedValue([KIND, CODEX_KIND])
    const start = vi.spyOn(llm, 'startDeviceLogin').mockResolvedValue({
      ref: 'login-ref',
      user_code: 'DEMO-CODE',
      verification_uri: 'https://example.test/device',
      interval_s: 60,
      expires_in_s: 180,
    })
    vi.spyOn(llm, 'listProviders').mockResolvedValue(
      page([
        provider(),
        provider({ id: 'p2', name: '我的 Codex', kind: 'codex_oauth' }),
      ]),
    )
    const wrapper = await render([VIEW, MANAGE])
    const loginButton = wrapper
      .findAll('button')
      .find((node) => node.text() === '登录账号')
    expect(loginButton?.isVisible()).toBe(false)
    await click(wrapper, '我的 Codex')
    expect(loginButton?.isVisible()).toBe(true)
    await click(wrapper, '登录账号')
    expect(start).toHaveBeenCalledWith('p2')
    const code = wrapper.getComponent(DeviceCodeCard)
    expect(code.text()).toContain('DEMO-CODE')
    await wrapper.get('button[aria-label="百炼"]').trigger('click')
    expect(code.isVisible()).toBe(false)
    await click(wrapper, '我的 Codex')
    expect(code.isVisible()).toBe(true)
    await click(wrapper, '取消')
    expect(wrapper.findComponent(DeviceCodeCard).exists()).toBe(false)
    expect(llm.readCredential).toHaveBeenCalledWith('p2')
    expect(llm.readCredential).toHaveBeenCalledTimes(1)
    wrapper.getComponent(CodexAccountPanel).vm.$emit('changed')
    await flushPromises()
    expect(assistant.probeCapability).toHaveBeenCalledTimes(2)
  })

  /** 验证无需端点的供应商不展示测试连接按钮。 */
  it('没有端点的那一路不摆「测试连接」', async () => {
    vi.spyOn(llm, 'listKinds').mockResolvedValue([CODEX_KIND])
    vi.spyOn(llm, 'listProviders').mockResolvedValue(
      page([provider({ id: 'p2', name: '我的 Codex', kind: 'codex_oauth' })]),
    )
    const wrapper = await render()
    expect(wrapper.find('button[aria-label="测试连接"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="编辑"]').exists()).toBe(true)
  })

  /** 验证仅持有查看权限时展示目录并隐藏写操作按钮。 */
  it('只有 llm:view 的人看得见目录但没有任何写按钮', async () => {
    const wrapper = await render([VIEW])
    expect(wrapper.text()).toContain('百炼')
    expect(wrapper.text()).toContain('只读')
    expect(wrapper.find('button[aria-label="删除"]').exists()).toBe(false)
  })

  /** 验证缺少查看权限时不展示供应商目录。 */
  it('没有 llm:view 的人什么目录都看不到', async () => {
    const wrapper = await render([])
    expect(wrapper.text()).not.toContain('百炼')
  })

  /** 验证知识库生效状态展示重排启用情况与未启用原因。 */
  it('知识库那一栏把重排接没接、没接的原因一并摆出来', async () => {
    vi.spyOn(knowledge, 'readCapability').mockResolvedValue({
      isEmbeddingEnabled: true,
      isModelEnabled: false,
      isAsrEnabled: false,
      strategies: ['naive', 'hybrid', 'agentic'],
      readyStrategies: ['naive', 'hybrid'],
      sourceKinds: ['upload', 'platform'],
      acceptedSuffixes: ['.md'],
      index: { vector: 'pgvector', keyword: 'trgm', reason: '' },
      rerank: {
        isEnabled: false,
        model: '',
        reason: '还没给「知识库重排」分配模型',
      },
    })
    const wrapper = await render()
    await click(wrapper, '当前生效')
    expect(wrapper.text()).toContain('检索重排')
    expect(wrapper.text()).toContain('还没给「知识库重排」分配模型')
  })
})

/** 验证通过定向参数打开嵌入用途并保留返回原知识库链接。 */
it('定向链接直接打开知识库嵌入用途并保留返回的库', async () => {
  Object.assign(useRoute().query, {
    purpose: 'knowledge.embedding',
    baseId: 'b2',
  })
  const embedding = purpose({
    purpose: 'knowledge.embedding',
    label: '知识库嵌入',
    consumer: 'knowledge',
    kind: 'embedding',
  })
  vi.mocked(llm.listPurposes).mockResolvedValue([purpose(), embedding])
  const wrapper = await render()
  expect(wrapper.get('[data-purpose="knowledge.embedding"]').isVisible()).toBe(
    true,
  )
  expect(wrapper.find('[data-purpose="assistant.chat"]').exists()).toBe(false)
  const link = wrapper
    .findAllComponents(RouterLink)
    .find((item) => item.text().includes('返回原知识库'))
  expect(link?.props('to')).toEqual({
    path: '/knowledge',
    query: { baseId: 'b2' },
  })
  await click(wrapper, '新建嵌入供应商')
  expect(wrapper.getComponent(ProviderFormDialog).props('modelValue')).toBe(
    true,
  )
  expect(
    wrapper.getComponent(ProviderFormDialog).props('defaultModelKind'),
  ).toBe('embedding')
})

/** 验证存在兼容供应商时完成分配后自动跳回原知识库。 */
it('已有兼容供应商时完成分配后返回原知识库', async () => {
  Object.assign(useRoute().query, {
    purpose: 'knowledge.embedding',
    baseId: 'b2',
  })
  const embedding = purpose({
    purpose: 'knowledge.embedding',
    label: '知识库嵌入',
    consumer: 'knowledge',
    kind: 'embedding',
  })
  const ready = provider({
    models: [
      { name: 'embed', kind: 'embedding', has_vision: false, dimensions: 1536 },
    ],
  })
  vi.mocked(llm.listProviders).mockResolvedValue(page([ready]))
  vi.mocked(llm.listPurposes).mockResolvedValue([embedding])
  vi.spyOn(llm, 'assignPurpose').mockResolvedValue({
    ...embedding,
    provider_id: ready.id,
    provider_name: ready.name,
    model_name: 'embed',
  })
  const wrapper = await render()
  expect(wrapper.text()).not.toContain('新建嵌入供应商')
  wrapper
    .getComponent(PurposeBoard)
    .vm.$emit('assign', embedding.purpose, ready.id, 'embed')
  await flushPromises()
  expect(routing.push).toHaveBeenCalledWith({
    path: '/knowledge',
    query: { baseId: 'b2' },
  })
})

/** 验证智能搜索嵌入模型变更后支持确认并触发向量重建。 */
it('智能搜索嵌入模型更改后支持在模型管理页确认并重新生成向量', async () => {
  const pointPurpose = purpose({
    purpose: 'platform.embedding',
    label: '点位智能搜索嵌入',
    consumer: 'platform',
    kind: 'embedding',
    has_env_default: false,
  })
  const needsRebuild = {
    status: 'needs_rebuild' as const,
    is_rebuild_required: true,
    total_points: 50,
    indexed_points: 0,
    pending_points: 50,
    failed_points: 0,
    active_indexed_points: 50,
    configured: {
      purpose: 'platform.embedding',
      provider_name: '百炼',
      model_name: 'embed-v2',
      dimensions: 1024,
      is_fallback: false,
    },
    active: {
      purpose: 'knowledge.embedding',
      provider_name: '百炼',
      model_name: 'embed-v1',
      dimensions: 1024,
      is_fallback: false,
    },
    rebuild_epoch: 0,
    rebuild_requested_at: null,
    last_indexed_at: null,
    note: '智能搜索嵌入模型已更改，请点击「重新生成向量」后启用新模型语义检索',
  }
  const rebuilding = {
    ...needsRebuild,
    status: 'rebuilding' as const,
    is_rebuild_required: false,
    rebuild_epoch: 1,
    note: '正在生成点位向量，还有 50 个点位待处理',
  }
  vi.mocked(llm.listPurposes).mockResolvedValue([pointPurpose])
  vi.mocked(llm.readPointEmbeddingStatus).mockResolvedValue(needsRebuild)
  const rebuildSpy = vi
    .spyOn(llm, 'rebuildPointEmbeddings')
    .mockResolvedValue(rebuilding)

  const wrapper = await renderWithHosts()
  await click(wrapper, '用途分配')
  await flushPromises()
  expect(wrapper.text()).toContain('待重新生成')

  await wrapper
    .get('[data-test="rebuild-point-embeddings-btn"]')
    .trigger('click')
  await flushPromises()
  useConfirm().resolve(true)
  await flushPromises()

  expect(rebuildSpy).toHaveBeenCalledWith({ mode: 'full' })
  expect(wrapper.text()).toContain('向量生成中')
})

/** @fileoverview 模型供应商配置弹窗组件的行为测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type {
  LlmProbeResult,
  LlmProvider,
  LlmProviderKind,
} from '@dt/contracts'

import { DtModal, DtSelect } from '@dt/ui'

import * as llm from '@/api/llmProviders'
import ProviderFormDialog from '@/pages/System/Models/components/ProviderFormDialog.vue'

/**
 * 构造供应商配置测试数据。
 * @param over 需要覆盖的字段
 */
function provider(over: Partial<LlmProvider> = {}): LlmProvider {
  return {
    id: 'p1',
    name: '百炼',
    kind: 'openai_compat',
    base_url: 'https://endpoint/v1',
    api_key_hint: '…1234',
    is_enabled: true,
    extra_body: null,
    options: null,
    models: [
      { name: 'qwen-plus', kind: 'chat', has_vision: false, dimensions: null },
    ],
    notes: '',
    assigned_purposes: ['assistant.chat'],
    updated_by: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...over,
  }
}

// 供应商形态测试清单
const KINDS: LlmProviderKind[] = [
  {
    code: 'openai_compat',
    label: 'OpenAI 兼容端点',
    description: '填端点与密钥',
    is_endpoint_required: true,
    is_login_required: false,
    model_kinds: ['chat', 'embedding', 'rerank'],
    consumers: ['assistant', 'knowledge'],
    efforts: [],
    rerank_dialects: [
      { code: 'jina', label: 'Jina 兼容', description: '打 /rerank' },
      { code: 'dashscope', label: '原生', description: '端点填到 /api/v1' },
    ],
    presets: [
      {
        code: 'dashscope',
        label: '阿里云百炼',
        base_url: 'https://dashscope.example/v1',
      },
    ],
  },
  {
    code: 'mineru',
    label: 'MinerU 文档解析',
    description: '',
    is_endpoint_required: true,
    is_login_required: false,
    consumers: ['knowledge'],
    model_kinds: ['parser'],
    efforts: [],
    rerank_dialects: [],
    presets: [],
  },
  {
    code: 'funasr',
    label: 'FunASR 语音识别',
    description: '',
    is_endpoint_required: true,
    is_login_required: false,
    consumers: ['knowledge'],
    model_kinds: ['asr'],
    efforts: [],
    rerank_dialects: [],
    presets: [],
  },
  {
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
  },
]

/**
 * 挂载供应商表单弹窗组件。
 * @param editing 编辑中的供应商记录
 */
function render(editing: LlmProvider | null = null) {
  return mount(ProviderFormDialog, {
    props: { modelValue: true, provider: editing, kinds: KINDS },
    global: { stubs: { teleport: true } },
  })
}

/**
 * 按标签文本查找对应的输入框元素。
 * @param wrapper 组件挂载包装器
 * @param label 输入框标签前缀
 */
function inputOf(wrapper: ReturnType<typeof render>, label: string) {
  const labelled = wrapper
    .findAll('label')
    .find((node) => node.text().startsWith(label))
  const id = labelled?.attributes('for')
  return wrapper.find(`#${id}`)
}

/**
 * 点击包含指定文案的按钮并等待异步更新。
 * @param wrapper 组件挂载包装器
 * @param text 按钮包含的文本
 */
async function clickButton(
  wrapper: ReturnType<typeof render>,
  text: string,
): Promise<void> {
  const button = wrapper
    .findAll('button')
    .find((node) => node.text().includes(text))
  await button?.trigger('click')
  await flushPromises()
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  vi.spyOn(llm, 'createProvider').mockResolvedValue(provider())
  vi.spyOn(llm, 'updateProvider').mockResolvedValue(provider())
  vi.spyOn(llm, 'probeDraft').mockResolvedValue({
    is_ok: true,
    message: '端点可用，自报 2 个模型',
    model_names: ['qwen-plus', 'text-embedding-v3'],
  })
  vi.spyOn(llm, 'probeProvider').mockResolvedValue({
    is_ok: false,
    message: '端点拒绝了这把密钥',
    model_names: [],
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 测试供应商表单弹窗基础交互与连接测试逻辑。 */
describe('供应商弹窗', () => {
  /** 验证校验不通过时阻止提交并展示原因。 */
  it('校验不过就不发请求，并把原因摆出来', async () => {
    const wrapper = render()
    await clickButton(wrapper, '保存')
    expect(llm.createProvider).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('请填写供应商名称')
  })

  /** 验证新建供应商时正确提交表单数据并关闭弹窗。 */
  it('新建时把表单换算成入参发出去', async () => {
    const wrapper = render()
    await inputOf(wrapper, '名称').setValue('百炼')
    await inputOf(wrapper, '端点地址').setValue('https://endpoint/v1/')
    await inputOf(wrapper, 'API 密钥').setValue('sk-secret')
    await clickButton(wrapper, '添加模型')
    await wrapper.find('input[placeholder="模型代号"]').setValue('qwen-plus')
    await clickButton(wrapper, '保存')
    expect(llm.createProvider).toHaveBeenCalledWith({
      name: '百炼',
      kind: 'openai_compat',
      base_url: 'https://endpoint/v1/',
      api_key: 'sk-secret',
      is_enabled: true,
      extra_body: null,
      options: null,
      models: [
        {
          name: 'qwen-plus',
          kind: 'chat',
          has_vision: false,
          dimensions: null,
        },
      ],
      notes: '',
    })
    expect(wrapper.emitted('saved')).toEqual([['供应商已创建', provider().id]])
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
  })

  /** 验证编辑时密钥留空不包含密钥字段。 */
  it('编辑态密钥留空时请求体里没有那一格', async () => {
    const wrapper = render(provider())
    await inputOf(wrapper, '名称').setValue('改名')
    await clickButton(wrapper, '保存')
    const [, body] = vi.mocked(llm.updateProvider).mock.calls[0] ?? []
    expect(body).toBeDefined()
    expect(body).not.toHaveProperty('api_key')
    expect(body?.name).toBe('改名')
  })

  /** 验证编辑已绑定用途的供应商时展示影响提示。 */
  it('编辑态提醒改动会影响指着它的用途', () => {
    const wrapper = render(provider())
    expect(wrapper.text()).toContain('1 个用途')
  })

  /** 验证新建态测试连接使用表单参数并允许将返回模型填入列表。 */
  it('新建态的测试连接拿表单里的地址与密钥去探，并把自报的模型摆成可点的片', async () => {
    const wrapper = render()
    await inputOf(wrapper, '端点地址').setValue('https://endpoint/v1')
    await inputOf(wrapper, 'API 密钥').setValue('sk-secret')
    await clickButton(wrapper, '测试连接')
    expect(llm.probeDraft).toHaveBeenCalledWith(
      {
        base_url: 'https://endpoint/v1',
        api_key: 'sk-secret',
      },
      expect.any(AbortSignal),
    )
    expect(wrapper.text()).toContain('端点可用')
    await clickButton(wrapper, 'text-embedding-v3')
    expect(wrapper.find('input[placeholder="向量维数"]').exists()).toBe(true)
  })

  /** 验证编辑态未填新密钥时测试连接使用已存储密钥。 */
  it('编辑态没填新密钥时测试连接走库里那把，密钥不出门', async () => {
    const wrapper = render(provider())
    await clickButton(wrapper, '测试连接')
    expect(llm.probeProvider).toHaveBeenCalledWith(
      'p1',
      expect.any(AbortSignal),
    )
    expect(llm.probeDraft).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('拒绝了这把密钥')
  })

  /** 验证修改端点但未填写新密钥时禁用测试连接并提示先保存。 */
  it('编辑端点但未填新密钥时禁用测试并提示先保存', async () => {
    const wrapper = render(provider())
    await inputOf(wrapper, '端点地址').setValue('https://changed/v1')
    const button = wrapper
      .findAll('button')
      .find((node) => node.text().includes('测试连接'))
    expect(button?.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('端点地址已修改，请先保存后再测试连接')
    await clickButton(wrapper, '测试连接')
    expect(llm.probeProvider).not.toHaveBeenCalled()
    expect(llm.probeDraft).not.toHaveBeenCalled()
  })

  /** 验证修改端点并填写新密钥时测试当前表单配置。 */
  it('编辑端点并填新密钥时测试当前表单', async () => {
    const wrapper = render(provider())
    await inputOf(wrapper, '端点地址').setValue('https://changed/v1')
    await inputOf(wrapper, 'API 密钥').setValue('sk-new')
    await clickButton(wrapper, '测试连接')
    expect(llm.probeDraft).toHaveBeenCalledWith(
      {
        base_url: 'https://changed/v1',
        api_key: 'sk-new',
      },
      expect.any(AbortSignal),
    )
    expect(llm.probeProvider).not.toHaveBeenCalled()
  })

  /** 验证端点地址恢复原值或仅含首尾空白时仍可测试已存储密钥。 */
  it('端点改回原值或仅增加空白时仍可测试存储的密钥', async () => {
    const wrapper = render(provider())
    await inputOf(wrapper, '端点地址').setValue('https://changed/v1')
    await inputOf(wrapper, '端点地址').setValue(' https://endpoint/v1 ')
    await clickButton(wrapper, '测试连接')
    expect(llm.probeProvider).toHaveBeenCalledWith(
      'p1',
      expect.any(AbortSignal),
    )
  })

  /** 验证兼容端点和 MinerU 草稿探测前校验必填端点地址与密钥。 */
  it.each([
    { kind: 'openai_compat', address: 'https://endpoint/v1' },
    { kind: 'mineru', address: 'https://host/mineru/deployments/demo' },
  ])(
    '$kind 草稿探测留空端点或密钥时直接前端提示且不发请求',
    async ({ kind, address }) => {
      const wrapper = render()
      if (kind !== 'openai_compat') {
        wrapper
          .findAllComponents(DtSelect)[0]
          ?.vm.$emit('update:modelValue', kind)
        await flushPromises()
      }
      await clickButton(wrapper, '测试连接')
      expect(llm.probeDraft).not.toHaveBeenCalled()
      expect(wrapper.text()).toContain('请填写端点地址')

      await inputOf(wrapper, '端点地址').setValue('not-a-url')
      await clickButton(wrapper, '测试连接')
      expect(llm.probeDraft).not.toHaveBeenCalled()
      expect(wrapper.text()).toContain('http:// 或 https://')

      await inputOf(wrapper, '端点地址').setValue(address)
      await clickButton(wrapper, '测试连接')
      expect(llm.probeDraft).not.toHaveBeenCalled()
      expect(wrapper.text()).toContain('请填写 API 密钥')
    },
  )

  /** 验证移除模型按钮带 title 提示且提交中弹窗开启 preventClose 并禁用取消。 */
  it('移除模型按钮带 title 提示且提交中阻止关闭弹窗', async () => {
    let settleCreate!: (row: LlmProvider) => void
    vi.spyOn(llm, 'createProvider').mockImplementation(
      () =>
        new Promise<LlmProvider>((resolve) => {
          settleCreate = resolve
        }),
    )
    const wrapper = render()
    await inputOf(wrapper, '名称').setValue('百炼')
    await inputOf(wrapper, '端点地址').setValue('https://endpoint/v1')
    await inputOf(wrapper, 'API 密钥').setValue('sk-secret')
    await clickButton(wrapper, '添加模型')
    const removeBtn = wrapper.get('button[aria-label="移除模型"]')
    expect(removeBtn.attributes('title')).toBe('移除模型')
    await wrapper.find('input[placeholder="模型代号"]').setValue('qwen-plus')

    await clickButton(wrapper, '保存')
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(true)
    const cancel = wrapper
      .findAll('button')
      .find((node) => node.text().trim() === '取消')
    expect(cancel?.attributes('disabled')).toBeDefined()

    settleCreate(provider())
    await flushPromises()
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(false)
  })
})

/** 测试表单按供应商类型动态渲染字段的行为。 */
describe('按类型摆格子', () => {
  /**
   * 切换供应商类型下拉选项。
   * @param wrapper 组件挂载包装器
   * @param code 目标供应商类型编码
   */
  async function pickKind(
    wrapper: ReturnType<typeof render>,
    code: string,
  ): Promise<void> {
    const found = wrapper.findAllComponents(DtSelect)[0]
    found?.vm.$emit('update:modelValue', code)
    await flushPromises()
  }

  /** 验证 MinerU 类型支持部署地址、专用密钥并自动登记 pipeline 模型。 */
  it('MinerU 使用部署地址与专用密钥，直接登记 pipeline', async () => {
    const wrapper = render()
    await pickKind(wrapper, 'mineru')
    await inputOf(wrapper, '名称').setValue('解析服务')
    await inputOf(wrapper, '端点地址').setValue(
      'https://host/mineru/deployments/demo',
    )
    await inputOf(wrapper, 'API 密钥').setValue('test-token')
    await inputOf(wrapper, 'OCR 语言').setValue('en')
    await clickButton(wrapper, '测试连接')
    expect(llm.probeDraft).toHaveBeenCalledWith(
      {
        kind: 'mineru',
        base_url: 'https://host/mineru/deployments/demo',
        api_key: 'test-token',
      },
      expect.any(AbortSignal),
    )
    await clickButton(wrapper, '保存')
    expect(llm.createProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'mineru',
        models: [
          {
            name: 'pipeline',
            kind: 'parser',
            dimensions: null,
            has_vision: false,
          },
        ],
        options: { lang: 'en', formula_enabled: true, table_enabled: true },
      }),
    )
  })

  /** 验证 FunASR 类型校验 WebSocket 地址、支持留空密钥并自动登记 2pass 模型。 */
  it('FunASR 使用完整 WebSocket 地址、自动登记 2pass，密钥可留空', async () => {
    const wrapper = render()
    await pickKind(wrapper, 'funasr')
    await inputOf(wrapper, '名称').setValue('语音服务')
    const endpoint = inputOf(wrapper, 'WebSocket 地址')
    await endpoint.setValue('https://speech.example/recognize/')
    await clickButton(wrapper, '测试连接')
    await clickButton(wrapper, '保存')
    expect(llm.probeDraft).not.toHaveBeenCalled()
    expect(llm.createProvider).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('ws:// 或 wss://')
    const baseUrl = 'wss://speech.example/recognize/'
    await endpoint.setValue(baseUrl)
    await clickButton(wrapper, '测试连接')
    expect(llm.probeDraft).toHaveBeenCalledWith(
      { kind: 'funasr', base_url: baseUrl },
      expect.any(AbortSignal),
    )
    expect(inputOf(wrapper, 'API 密钥').attributes('required')).toBeUndefined()
    expect(wrapper.text()).not.toContain('额外请求体')
    await clickButton(wrapper, '保存')
    const body = vi.mocked(llm.createProvider).mock.calls[0]?.[0]
    expect(body).toMatchObject({
      kind: 'funasr',
      base_url: baseUrl,
      models: [{ name: '2pass', kind: 'asr' }],
    })
    expect(body).not.toHaveProperty('api_key')
  })

  /** 验证修改 FunASR 地址后忽略旧地址的迟到测试结果。 */
  it('FunASR 地址改动后，迟到的连接结果不覆盖当前地址的结果', async () => {
    /**
     * 延迟结算旧地址探测结果的占位函数。
     * @param result 探测结果
     */
    let settleOld: (result: LlmProbeResult) => void = () => undefined
    vi.mocked(llm.probeDraft)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            settleOld = resolve
          }),
      )
      .mockResolvedValueOnce({
        is_ok: true,
        message: '当前地址握手成功',
        model_names: [],
      })
    const wrapper = render()
    await pickKind(wrapper, 'funasr')
    const address = inputOf(wrapper, 'WebSocket 地址')
    await address.setValue('ws://old.example/speech')
    await clickButton(wrapper, '测试连接')
    await address.setValue('ws://current.example/speech')
    expect(vi.mocked(llm.probeDraft).mock.calls[0]?.[1]?.aborted).toBe(true)
    await clickButton(wrapper, '测试连接')
    settleOld({ is_ok: false, message: '旧地址握手失败', model_names: [] })
    await flushPromises()
    expect(wrapper.text()).toContain('当前地址握手成功')
    expect(wrapper.text()).not.toContain('旧地址握手失败')
  })

  /** 验证端点类供应商展示地址、密钥和测试连接入口。 */
  it('端点那一类摆地址、密钥与测试连接', () => {
    const wrapper = render()
    expect(inputOf(wrapper, '端点地址').exists()).toBe(true)
    expect(inputOf(wrapper, 'API 密钥').exists()).toBe(true)
    expect(wrapper.text()).toContain('测试连接')
    expect(wrapper.text()).not.toContain('默认推理档位')
  })

  /** 验证订阅类供应商隐藏端点与密钥字段并展示默认推理档位。 */
  it('订阅那一类整格不摆端点与密钥，改摆推理档位', async () => {
    const wrapper = render()
    await pickKind(wrapper, 'codex_oauth')
    expect(inputOf(wrapper, '端点地址').exists()).toBe(false)
    expect(inputOf(wrapper, 'API 密钥').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('测试连接')
    expect(wrapper.text()).toContain('默认推理档位')
  })

  /** 验证选择预设会自动填入端点地址。 */
  it('预设点一下填上地址', async () => {
    const wrapper = render()
    await clickButton(wrapper, '阿里云百炼')
    expect(
      (inputOf(wrapper, '端点地址').element as HTMLInputElement).value,
    ).toBe('https://dashscope.example/v1')
  })

  /** 验证切换供应商类型时清空上一类型专用字段。 */
  it('换类型时把上一类填的东西清掉', async () => {
    const wrapper = render()
    await inputOf(wrapper, '端点地址').setValue('https://someone/v1')
    await pickKind(wrapper, 'codex_oauth')
    await pickKind(wrapper, 'openai_compat')
    expect(
      (inputOf(wrapper, '端点地址').element as HTMLInputElement).value,
    ).toBe('')
  })

  /** 验证切换供应商类型时保留已输入的名称与备注。 */
  it('换类型保留已填的名称与备注', async () => {
    const wrapper = render()
    await inputOf(wrapper, '名称').setValue('我的端点')
    await pickKind(wrapper, 'codex_oauth')
    expect((inputOf(wrapper, '名称').element as HTMLInputElement).value).toBe(
      '我的端点',
    )
  })

  /** 验证编辑态仅展示供应商类型而不允许修改。 */
  it('编辑态只报类型，不给改', () => {
    const wrapper = render(provider({ kind: 'codex_oauth' }))
    expect(wrapper.text()).toContain('类型：Codex 订阅')
    expect(wrapper.text()).not.toContain('供应商类型')
  })

  /** 验证支持重排的类型展示重排接口格式选项及默认值说明。 */
  it('重排接口格式那一格只在配得出它的类型上摆，缺省项照着后端说的默认说话', () => {
    const wrapper = render()
    expect(wrapper.text()).toContain('重排接口格式')
    expect(wrapper.text()).toContain('按默认（Jina 兼容）')
  })

  /** 验证不支持重排的类型隐藏重排接口格式选项。 */
  it('登记不了重排的类型上没有这一格', async () => {
    const wrapper = render()
    await pickKind(wrapper, 'codex_oauth')
    expect(wrapper.text()).not.toContain('重排接口格式')
  })

  /** 验证选中重排接口格式后展示对应说明文案。 */
  it('选中的那一套线形把「端点要填到哪」说出来', async () => {
    const wrapper = render()
    const select = wrapper
      .findAllComponents(DtSelect)
      .find((one) => one.props('label') === '重排接口格式')
    select?.vm.$emit('update:modelValue', 'dashscope')
    await flushPromises()
    expect(wrapper.text()).toContain('端点填到 /api/v1')
  })
})

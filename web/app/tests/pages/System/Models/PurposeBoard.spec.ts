/** @fileoverview 模型用途分配板组件的行为测试。 */
import { nextTick } from 'vue'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type {
  LlmProvider,
  LlmPurpose,
  PointEmbeddingStatus,
} from '@dt/contracts'
import { DtSelect } from '@dt/ui'

import PurposeBoard from '@/pages/System/Models/components/PurposeBoard.vue'

/**
 * 构造供应商测试数据。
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
      { name: 'qwen-vl', kind: 'chat', has_vision: true, dimensions: null },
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

// 仅登记嵌入模型的测试供应商
const EMBEDDING_ONLY = provider({
  id: 'p2',
  name: '只有嵌入',
  models: [
    { name: 'embed-1', kind: 'embedding', has_vision: false, dimensions: 1024 },
  ],
})

/**
 * 挂载用途分配板组件。
 * @param purposes 用途列表
 * @param providers 供应商列表
 * @param canManage 是否具备管理权限
 * @param pointEmbedding 点位向量状态
 */
function render(
  purposes: LlmPurpose[],
  providers: LlmProvider[],
  canManage = true,
  pointEmbedding: PointEmbeddingStatus | null = null,
) {
  return mount(PurposeBoard, {
    props: { purposes, providers, canManage, pointEmbedding },
    global: { stubs: { teleport: true } },
  })
}

/** 测试中访问下拉组件实例所需的最小接口形状。 */
interface SelectLike {
  $emit: (event: 'update:modelValue', value: string) => void
  modelValue: string
  options: readonly { value: string }[]
}

/**
 * 判断未知值是否符合下拉组件测试接口形状。
 * @param value 待检查的值
 */
function isSelectLike(value: unknown): value is SelectLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    '$emit' in value &&
    'options' in value
  )
}

/**
 * 获取作用域内指定序号的下拉组件实例。
 * @param scope 查询作用域
 * @param index 下拉组件序号
 */
function selectAt(
  scope: { findAllComponents: (definition: typeof DtSelect) => unknown[] },
  index: number,
): SelectLike {
  const found: unknown = scope.findAllComponents(DtSelect)[index]
  const vm: unknown =
    typeof found === 'object' && found !== null && 'vm' in found
      ? found.vm
      : undefined
  if (!isSelectLike(vm)) throw new Error(`第 ${index + 1} 个下拉不存在`)
  return vm
}

/** 测试用途分配板展示与交互行为。 */
describe('用途分配板', () => {
  /** 验证未分配的用途显示沿用环境变量默认配置提示。 */
  it('没分配的用途写清是沿用环境变量', () => {
    const wrapper = render([purpose()], [provider()])
    expect(wrapper.text()).toContain('使用服务端环境变量中的默认配置')
  })

  /** 验证已分配的用途展示当前供应商与模型名称。 */
  it('分配了的用途写出当前走的哪一路哪个模型', () => {
    const wrapper = render(
      [
        purpose({
          provider_id: 'p1',
          provider_name: '百炼',
          model_name: 'qwen-plus',
        }),
      ],
      [provider()],
    )
    expect(wrapper.text()).toContain('当前：百炼 / qwen-plus')
  })

  /** 验证用途按消费方分组并展示对应标题。 */
  it('按消费方分组，两组各自有标题', () => {
    const wrapper = render(
      [
        purpose(),
        purpose({
          purpose: 'knowledge.embedding',
          label: '文档嵌入',
          kind: 'embedding',
          consumer: 'knowledge',
        }),
      ],
      [provider(), EMBEDDING_ONLY],
    )
    expect(wrapper.text()).toContain('AI 助手')
    expect(wrapper.text()).toContain('知识库')
  })

  /** 验证只读权限下隐藏操作控件但保留当前分配展示。 */
  it('只读账号看不到任何下拉与按钮，但看得见当前分配', () => {
    const wrapper = render([purpose()], [provider()], false)
    expect(wrapper.find('button').exists()).toBe(false)
    expect(wrapper.findAllComponents(DtSelect)).toHaveLength(0)
    expect(wrapper.text()).toContain('使用服务端环境变量中的默认配置')
  })

  /** 验证选择供应商与模型后点击保存抛出正确分配事件。 */
  it('选好供应商与模型再点保存，抛出的正是那一组', async () => {
    const wrapper = render([purpose()], [provider()])
    const row = wrapper.find('[data-purpose="assistant.chat"]')
    selectAt(row, 0).$emit('update:modelValue', 'p1')
    await nextTick()
    selectAt(row, 1).$emit('update:modelValue', 'qwen-vl')
    await nextTick()
    const save = row.findAll('button').find((one) => one.text() === '保存')
    expect(save?.attributes('disabled')).toBeUndefined()
    await save?.trigger('click')
    expect(wrapper.emitted('assign')).toEqual([
      ['assistant.chat', 'p1', 'qwen-vl'],
    ])
  })

  /** 验证仅有一个兼容模型时选择供应商后自动选中该模型。 */
  it('只有一个配得上的模型时选了供应商就自动选中它', async () => {
    const wrapper = render(
      [purpose({ is_vision_required: true, purpose: 'assistant.vision' })],
      [provider()],
    )
    const row = wrapper.find('[data-purpose="assistant.vision"]')
    selectAt(row, 0).$emit('update:modelValue', 'p1')
    await nextTick()
    expect(selectAt(row, 1).modelValue).toBe('qwen-vl')
  })

  /** 验证工作流助手用途独立分配并展示未启用提示。 */
  it('工作流助手单独分配对话模型并显示未启用状态', async () => {
    const wrapper = render(
      [
        purpose(),
        purpose({
          purpose: 'assistant.workflow',
          label: '工作流助手',
          has_env_default: false,
        }),
      ],
      [provider(), EMBEDDING_ONLY],
    )
    const row = wrapper.find('[data-purpose="assistant.workflow"]')
    expect(row.text()).toContain('当前部署不启用此功能')
    expect(row.text()).not.toContain('使用服务端环境变量中的默认配置')
    expect(selectAt(row, 0).options.map((one) => one.value)).toEqual(['p1'])

    selectAt(row, 0).$emit('update:modelValue', 'p1')
    await nextTick()
    selectAt(row, 1).$emit('update:modelValue', 'qwen-plus')
    await nextTick()
    const save = row.findAll('button').find((one) => one.text() === '保存')
    await save?.trigger('click')
    expect(wrapper.emitted('assign')).toEqual([
      ['assistant.workflow', 'p1', 'qwen-plus'],
    ])
  })

  /** 验证嵌入用途仅列出登记了嵌入模型的供应商。 */
  it('嵌入用途的供应商下拉里没有只登记了对话模型的那一路', () => {
    const wrapper = render(
      [purpose({ purpose: 'knowledge.embedding', kind: 'embedding' })],
      [provider(), EMBEDDING_ONLY],
    )
    const row = wrapper.find('[data-purpose="knowledge.embedding"]')
    const options = selectAt(row, 0).options
    expect(options.map((one) => one.value)).toEqual(['p2'])
  })

  /** 验证清除按钮仅在已分配时展示并触发清除事件。 */
  it('清除只在有分配时出现，点了抛用途码', async () => {
    const wrapper = render(
      [
        purpose({
          provider_id: 'p1',
          provider_name: '百炼',
          model_name: 'qwen-plus',
        }),
      ],
      [provider()],
    )
    const clear = wrapper.findAll('button').find((one) => one.text() === '清除')
    await clear?.trigger('click')
    expect(wrapper.emitted('clear')).toEqual([['assistant.chat']])
  })

  /** 验证处于变更锁定集合中的用途会禁用清除与保存按钮。 */
  it('处于 assigning 锁定中的用途禁用清除与保存按钮', async () => {
    const wrapper = mount(PurposeBoard, {
      props: {
        purposes: [
          purpose({
            provider_id: 'p1',
            provider_name: '百炼',
            model_name: 'qwen-plus',
          }),
          purpose({
            purpose: 'assistant.vision',
            label: '看图',
            provider_id: 'p1',
            provider_name: '百炼',
            model_name: 'qwen-vl',
          }),
        ],
        providers: [provider()],
        canManage: true,
        assigning: new Set(['assistant.chat']),
      },
      global: { stubs: { teleport: true } },
    })
    const lockedRow = wrapper.get('[data-purpose="assistant.chat"]')
    const freeRow = wrapper.get('[data-purpose="assistant.vision"]')
    selectAt(lockedRow, 1).$emit('update:modelValue', 'qwen-vl')
    await nextTick()
    const lockedSave = lockedRow
      .findAll('button')
      .find((one) => one.text() === '保存')
    expect(lockedSave?.attributes('disabled')).toBeDefined()
    expect(
      lockedRow.get('button[aria-label="清除"]').attributes('disabled'),
    ).toBeDefined()
    expect(
      freeRow.get('button[aria-label="清除"]').attributes('disabled'),
    ).toBeUndefined()
  })

  /** 验证重排用途展示独立标签且不提示沿用环境变量。 */
  it('重排那一档带自己的标签，且不许说「沿用环境变量」', () => {
    const wrapper = render(
      [
        purpose({
          purpose: 'knowledge.rerank',
          label: '检索重排',
          kind: 'rerank',
          consumer: 'knowledge',
          has_env_default: false,
        }),
      ],
      [],
    )
    expect(wrapper.text()).toContain('重排')
    expect(wrapper.text()).toContain('当前部署不启用此功能')
    expect(wrapper.text()).not.toContain('沿用该服务环境变量')
  })

  /** 验证智能搜索用途未单独配置时提示沿用知识库嵌入并支持触发向量重建。 */
  it('智能搜索未单独指定时明确提示沿用知识库文档嵌入并展示向量重建按钮', async () => {
    const pointStatus: PointEmbeddingStatus = {
      status: 'needs_rebuild',
      is_rebuild_required: true,
      total_points: 120,
      indexed_points: 0,
      pending_points: 120,
      failed_points: 0,
      active_indexed_points: 120,
      configured: {
        purpose: 'platform.embedding',
        provider_name: '只有嵌入',
        model_name: 'embed-1',
        dimensions: 1024,
        is_fallback: false,
      },
      active: {
        purpose: 'knowledge.embedding',
        provider_name: '旧服务',
        model_name: 'embed-old',
        dimensions: 1024,
        is_fallback: false,
      },
      rebuild_epoch: 0,
      rebuild_requested_at: null,
      last_indexed_at: null,
      note: '智能搜索嵌入模型已更改，请点击「重新生成向量」后启用新模型语义检索',
    }
    const wrapper = render(
      [
        purpose({
          purpose: 'knowledge.embedding',
          label: '文档嵌入',
          kind: 'embedding',
          consumer: 'knowledge',
          provider_id: 'p2',
          provider_name: '只有嵌入',
          model_name: 'embed-1',
        }),
        purpose({
          purpose: 'platform.embedding',
          label: '点位智能搜索嵌入',
          kind: 'embedding',
          consumer: 'platform',
          has_env_default: false,
        }),
      ],
      [provider(), EMBEDDING_ONLY],
      true,
      pointStatus,
    )
    expect(wrapper.text()).toContain('智能搜索')
    expect(wrapper.text()).toContain(
      '沿用「知识库 · 文档嵌入」（只有嵌入 / embed-1）',
    )
    expect(wrapper.text()).toContain('待重新生成')
    await wrapper
      .get('[data-test="rebuild-point-embeddings-btn"]')
      .trigger('click')
    expect(wrapper.emitted('rebuildPoints')).toEqual([['full']])
  })
})

/** 测试用途分配板草稿保持行为。 */
describe('用途分配板的草稿', () => {
  /** 验证更新其他用途配置后保留当前行未保存的草稿选择。 */
  it('保存一行后父层换掉整组用途，另一行没存的草稿不丢', async () => {
    const vision = purpose({ purpose: 'assistant.vision', label: '看图' })
    const wrapper = render([purpose(), vision], [provider()])
    const chat = wrapper.find('[data-purpose="assistant.chat"]')
    const other = wrapper.find('[data-purpose="assistant.vision"]')
    selectAt(chat, 0).$emit('update:modelValue', 'p1')
    selectAt(other, 0).$emit('update:modelValue', 'p1')
    await nextTick()
    selectAt(other, 1).$emit('update:modelValue', 'qwen-vl')
    await nextTick()
    await wrapper.setProps({
      purposes: [
        purpose({
          provider_id: 'p1',
          provider_name: '百炼',
          model_name: 'qwen-plus',
        }),
        { ...vision },
      ],
    })
    const after = wrapper.find('[data-purpose="assistant.vision"]')
    expect(selectAt(after, 0).modelValue).toBe('p1')
    expect(selectAt(after, 1).modelValue).toBe('qwen-vl')
  })
})

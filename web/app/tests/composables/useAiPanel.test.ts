/** @fileoverview 验证助手面板的工作面生命周期、能力探测、会话创建、历史回放、模型切换与提问路由行为。 */
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import type {
  AssistantMessage,
  AssistantSession,
  AssistantSessionDetail,
} from '@dt/contracts'
import { useToast } from '@dt/ui'

import * as api from '@/api/assistant'
import { useAiPanel, type AiPanel } from '@/composables/useAiPanel'
import { askUser } from '@/features/ai/askBridge'
import { __resetAiPorts, setAiPorts } from '@/features/ai/ports'
import {
  activeSurface,
  __resetSurfaces,
  type AiSurface,
} from '@/features/ai/surfaces'

/** 构造测试助手工作面对象。 */
function surface(): AiSurface {
  return {
    kind: 'dashboard-editor',
    label: '大屏编辑器',
    tools: [],
    snapshot: () => ({}),
    run: () => Promise.resolve(null),
  }
}

/** 面板测试宿主上下文。 */
interface Harness {
  panel: AiPanel
  wrapper: ReturnType<typeof mount>
}

/** 挂载助手面板测试宿主并返回面板与挂载器。 */
function setup(): Harness {
  let panel!: AiPanel
  const host = defineComponent({
    /** 绑定测试助手面板实例。 */
    setup() {
      panel = useAiPanel({ surface: surface, refId: () => 'db1' })
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  return { panel, wrapper }
}

/** 验证缓存页签失活与重新激活时的工作面登记状态。 */
it('缓存页签切回时恢复自己的助手工作面，隐藏时撤销登记', async () => {
  const visible = ref(true)
  const ownSurface = surface()
  const page = defineComponent({
    /** 挂载测试页签的助手工作面。 */
    setup() {
      useAiPanel({ surface: () => ownSurface, refId: () => 'db1' })
      return () => h('div', '编辑器')
    },
  })
  const host = defineComponent({
    setup: () => () => h(KeepAlive, () => (visible.value ? h(page) : null)),
  })
  const wrapper = mount(host)
  expect(activeSurface()).toBe(ownSurface)
  visible.value = false
  await nextTick()
  expect(activeSurface()).toBeNull()
  visible.value = true
  await nextTick()
  expect(activeSurface()).toBe(ownSurface)
  wrapper.unmount()
  expect(activeSurface()).toBeNull()
})

/**
 * 构造测试会话消息记录。
 * @param role 消息角色
 * @param text 消息文本
 * @param seq 消息序号
 */
function said(role: string, text: string, seq: number): AssistantMessage {
  return {
    id: `m${seq}`,
    session_id: 's1',
    seq,
    role,
    content_json: { text },
    usage_json: null,
    steps: [],
    created_at: '',
  }
}

/**
 * 构造测试会话记录。
 * @param overrides 需要覆盖的会话字段
 */
function rowOf(overrides: Partial<AssistantSession> = {}): AssistantSession {
  return {
    id: 's1',
    user_id: 'u1',
    title: '',
    surface_kind: 'dashboard-editor',
    surface_ref: 'db1',
    is_archived: false,
    row_version: 1,
    last_error: null,
    model_profile: 'default',
    reasoning_effort: null,
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

/**
 * 构造测试会话详情。
 * @param messages 消息列表
 * @param plan 计划内容
 */
function detailOf(
  messages: AssistantMessage[],
  plan: AssistantSessionDetail['plan_json'] = null,
): AssistantSessionDetail {
  return {
    id: 's1',
    user_id: 'u1',
    title: '',
    surface_kind: 'dashboard-editor',
    surface_ref: 'db1',
    is_archived: false,
    row_version: 1,
    last_error: null,
    model_profile: null,
    reasoning_effort: null,
    created_at: '',
    updated_at: '',
    messages,
    plan_json: plan,
  }
}

let created: ReturnType<typeof vi.fn<typeof api.createSession>>
let readBack: ReturnType<typeof vi.fn<typeof api.readSession>>
let patched: ReturnType<typeof vi.fn<typeof api.patchSession>>

beforeEach(() => {
  __resetAiPorts()
  __resetSurfaces()
  created = vi.fn<typeof api.createSession>().mockResolvedValue(rowOf())
  readBack = vi.fn<typeof api.readSession>().mockResolvedValue(null)
  patched = vi.fn<typeof api.patchSession>().mockResolvedValue(rowOf())
  vi.spyOn(api, 'createSession').mockImplementation(created)
  vi.spyOn(api, 'readSession').mockImplementation(readBack)
  vi.spyOn(api, 'patchSession').mockImplementation(patched)
})

afterEach(() => {
  __resetAiPorts()
  __resetSurfaces()
  vi.restoreAllMocks()
})

/** 验证工作面挂载登记与卸载注销。 */
describe('工作面的生命周期', () => {
  /** 验证挂载后自动登记工作面。 */
  it('挂载即登记', () => {
    const ctx = setup()
    expect(activeSurface()?.kind).toBe('dashboard-editor')
    ctx.wrapper.unmount()
  })

  /** 验证卸载后自动撤除工作面。 */
  it('卸载就撤掉', () => {
    const ctx = setup()
    ctx.wrapper.unmount()
    expect(activeSurface()).toBeNull()
  })
})

/** 验证助手能力探测状态。 */
describe('能力探测', () => {
  /** 验证未配置适配器时保持不可用。 */
  it('没装适配器时不问，入口保持不出现', async () => {
    const ctx = setup()
    await ctx.wrapper.vm.$nextTick()
    expect(ctx.panel.isAvailable.value).toBe(false)
    ctx.wrapper.unmount()
  })

  /** 验证探测到启用模型时标记可用。 */
  it('探到「接了模型」才把入口亮出来', async () => {
    setAiPorts({
      probe: () =>
        Promise.resolve({
          is_model_enabled: true,
          skills: [],
          models: [],
          default_model_id: '',
          default_effort: '',
          attachment_suffixes: [],
        }),
    })
    const ctx = setup()
    await ctx.wrapper.vm.$nextTick()
    await Promise.resolve()
    expect(ctx.panel.isAvailable.value).toBe(true)
    ctx.wrapper.unmount()
  })

  /** 验证探测失败时标记不可用。 */
  it('探不到就当作这套部署没有助手', async () => {
    setAiPorts({ probe: () => Promise.resolve(null) })
    const ctx = setup()
    await ctx.wrapper.vm.$nextTick()
    await Promise.resolve()
    expect(ctx.panel.isAvailable.value).toBe(false)
    ctx.wrapper.unmount()
  })
})

/** 验证打开面板时的会话创建与错误处理。 */
describe('打开面板', () => {
  /** 验证首次打开创建会话并传入工作面标识。 */
  it('第一次打开时建会话，并把工作面标识带过去', async () => {
    const ctx = setup()
    await ctx.panel.open()
    expect(ctx.panel.isOpen.value).toBe(true)
    expect(ctx.panel.sessionId.value).toBe('s1')
    expect(created).toHaveBeenCalledWith('dashboard-editor', 'db1')
    ctx.wrapper.unmount()
  })

  /** 验证已有会话时重复打开不新建会话。 */
  it('已经有会话就直接开，不再建一个', async () => {
    const ctx = setup()
    await ctx.panel.open()
    ctx.panel.close()
    await ctx.panel.open()
    expect(created).toHaveBeenCalledTimes(1)
    expect(ctx.panel.isOpen.value).toBe(true)
    ctx.wrapper.unmount()
  })

  /** 验证并发打开仅创建一个会话。 */
  it('连点两下只建一个会话', async () => {
    const ctx = setup()
    await Promise.all([ctx.panel.open(), ctx.panel.open()])
    expect(created).toHaveBeenCalledTimes(1)
    ctx.wrapper.unmount()
  })

  /** 验证建会话失败时保持面板关闭并提示错误。 */
  it('建会话失败时不留下半开的面板，并且说得出一句', async () => {
    created.mockRejectedValue(new Error('这一路模型不可用'))
    const toast = useToast()
    toast.clear()
    const ctx = setup()

    await ctx.panel.open()

    expect(
      toast.toasts.value.some((one) =>
        one.message.includes('这一路模型不可用'),
      ),
    ).toBe(true)
    expect(ctx.panel.isOpen.value).toBe(false)
    expect(ctx.panel.sessionId.value).toBeNull()
    ctx.wrapper.unmount()
  })
})

/** 验证历史消息回放与竞态取消。 */
describe('回放历史', () => {
  /** 验证打开面板时回放历史消息与计划。 */
  it('打开面板时把库里的历史与计划灌回时间线', async () => {
    const plan = {
      title: '绑三个点',
      state: 'active' as const,
      items: [{ title: '查点位', status: 'done' as const, note: '' }],
    }
    readBack.mockResolvedValue(
      detailOf(
        [said('user', '帮我绑点', 1), said('assistant', '好的', 2)],
        plan,
      ),
    )
    const ctx = setup()
    await ctx.panel.open()
    expect(ctx.panel.chat.entries.value.map((one) => one.text)).toEqual([
      '帮我绑点',
      '好的',
    ])
    expect(ctx.panel.chat.plan.value).toEqual(plan)
    ctx.wrapper.unmount()
  })

  /** 验证回放失败时不阻碍面板打开并追加提示。 */
  it('读不回历史不挡打开面板，只在时间线上说一句', async () => {
    readBack.mockRejectedValue(new Error('网断了'))
    const ctx = setup()
    await ctx.panel.open()
    expect(ctx.panel.isOpen.value).toBe(true)
    const roles = ctx.panel.chat.entries.value.map((one) => one.role)
    expect(roles).toEqual(['note'])
    ctx.wrapper.unmount()
  })

  /** 验证已有时间线内容时不重复回放。 */
  it('时间线已经有内容时不重复灌（来回开合面板）', async () => {
    readBack.mockResolvedValue(detailOf([said('user', '帮我绑点', 1)]))
    const ctx = setup()
    await ctx.panel.open()
    ctx.panel.close()
    await ctx.panel.open()
    expect(readBack).toHaveBeenCalledTimes(1)
    expect(ctx.panel.chat.entries.value).toHaveLength(1)
    ctx.wrapper.unmount()
  })

  /** 验证再次打开会取消前次未完成的回放请求。 */
  it('上一次读取还没回来又开了一次：后一次为准', async () => {
    let settleFirst!: (given: AssistantSessionDetail) => void
    const first = new Promise<AssistantSessionDetail>((resolve) => {
      settleFirst = resolve
    })
    const aborted = vi.fn()
    readBack
      .mockImplementationOnce((_sessionId: string, signal?: AbortSignal) => {
        signal?.addEventListener('abort', aborted)
        return first
      })
      .mockResolvedValueOnce(detailOf([said('user', '新历史', 1)]))
    const ctx = setup()
    const opened = ctx.panel.open()
    await vi.waitFor(() => expect(readBack).toHaveBeenCalledTimes(1))
    await ctx.panel.open()
    expect(aborted).toHaveBeenCalledTimes(1)
    settleFirst(detailOf([said('user', '旧历史', 1)]))
    await opened
    expect(ctx.panel.chat.entries.value.map((one) => one.text)).toEqual([
      '新历史',
    ])
    ctx.wrapper.unmount()
  })

  /** 验证卸载时会中止回放并忽略晚到结果。 */
  it('卸载中止在途回放，晚到的历史不会写回', async () => {
    /** 占位结算函数。 */
    let settle: (value: AssistantSessionDetail) => void = () => {}
    const history = new Promise<AssistantSessionDetail>((resolve) => {
      settle = resolve
    })
    const aborted = vi.fn()
    readBack.mockImplementationOnce(
      (_sessionId: string, signal?: AbortSignal) => {
        signal?.addEventListener('abort', aborted)
        return history
      },
    )
    const ctx = setup()
    const opened = ctx.panel.open()
    await vi.waitFor(() => expect(readBack).toHaveBeenCalledTimes(1))

    ctx.wrapper.unmount()
    expect(aborted).toHaveBeenCalledTimes(1)
    settle(detailOf([said('assistant', '卸载后到达的历史', 1)]))
    await opened

    expect(ctx.panel.chat.entries.value).toEqual([])
  })
})

/** 验证面板显示的模型档位来源。 */
describe('下拉显示的那一路', () => {
  /** 配置返回默认模型为 codex 的探测桩。 */
  function probesCodexAsDefault(): void {
    setAiPorts({
      probe: () =>
        Promise.resolve({
          is_model_enabled: true,
          skills: [],
          models: [],
          default_model_id: 'codex',
          default_effort: 'medium',
          attachment_suffixes: [],
        }),
    })
  }

  /** 验证建会话后采用会话记录中的模型档位。 */
  it('建完会话就以行上那一路为准，不是能力端点报的默认', async () => {
    probesCodexAsDefault()
    created.mockResolvedValue(rowOf({ model_profile: 'default' }))
    const ctx = setup()
    await ctx.wrapper.vm.$nextTick()
    await Promise.resolve()

    await ctx.panel.open()

    expect(ctx.panel.choice.value.profile).toBe('default')
    ctx.wrapper.unmount()
  })

  /** 验证建会话前暂用默认探测档位。 */
  it('会话还没建起来时先拿部署的默认占着', async () => {
    probesCodexAsDefault()
    const ctx = setup()
    await ctx.wrapper.vm.$nextTick()
    await Promise.resolve()

    expect(ctx.panel.choice.value.profile).toBe('codex')
    ctx.wrapper.unmount()
  })

  /** 验证切换模型后以服务端返回记录为准。 */
  it('换一路之后同样以服务端回的那一行为准', async () => {
    const ctx = setup()
    await ctx.panel.open()
    patched.mockResolvedValue(
      rowOf({ model_profile: 'codex', reasoning_effort: 'high' }),
    )

    await ctx.panel.pickModel({ profile: 'codex', effort: '' })

    expect(patched).toHaveBeenCalledWith('s1', { model_profile: 'codex' })
    expect(ctx.panel.choice.value).toEqual({
      profile: 'codex',
      effort: 'high',
    })
    ctx.wrapper.unmount()
  })
})

/** 验证模型切换与对话回合的互斥和核验流程。 */
describe('模型切换与回合互斥', () => {
  const usage = {
    used_tokens: 8000,
    max_tokens: 32768,
    percent: 24.4,
    is_estimated: true,
    state: 'ready',
    compression_count: 0,
  } as const

  /** 验证回合运行期间禁止切换模型且保留用量。 */
  it('回合运行中不切模型，也不清掉当前用量', async () => {
    const { panel, wrapper } = setup()
    await panel.open()
    panel.chat.isRunning.value = true
    panel.chat.contextUsage.value = usage
    await panel.pickModel({ profile: 'codex', effort: '' })
    expect(patched).not.toHaveBeenCalled()
    expect(panel.choice.value.profile).toBe('default')
    expect(panel.chat.contextUsage.value).toEqual(usage)
    wrapper.unmount()
  })

  /** 验证切换确认期间禁止发送与重复切换。 */
  it('等待确认时禁止新回合和重复切换，确认后才更新模型与用量', async () => {
    /** 占位结算函数。 */
    let settle: (row: AssistantSession) => void = () => {}
    patched.mockImplementation(
      () =>
        new Promise<AssistantSession>((resolve) => {
          settle = resolve
        }),
    )
    const advance = vi.fn(async function* () {
      await Promise.resolve()
      yield 'event: turn.done\ndata: {"reply":"完成"}\n\n'
    })
    setAiPorts({ advance })
    const { panel, wrapper } = setup()
    await panel.open()
    panel.chat.contextUsage.value = usage
    panel.compose.setDraft('保留这份草稿')
    const switching = panel.pickModel({ profile: 'codex', effort: '' })
    expect(panel.isPickingModel.value).toBe(true)
    expect(panel.choice.value.profile).toBe('default')
    expect(panel.chat.contextUsage.value).toEqual(usage)
    await panel.chat.send('不能抢先发送')
    await panel.pickModel({ profile: 'third', effort: '' })
    await panel.verifyModel()
    expect(advance).not.toHaveBeenCalled()
    expect(patched).toHaveBeenCalledTimes(1)
    expect(readBack).toHaveBeenCalledTimes(1)
    expect(panel.compose.draft.value).toBe('保留这份草稿')
    settle(rowOf({ model_profile: 'codex' }))
    await switching
    expect(panel.isPickingModel.value).toBe(false)
    expect(panel.choice.value.profile).toBe('codex')
    expect(panel.chat.contextUsage.value).toBeNull()
    await panel.chat.send('现在发送')
    expect(advance).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 验证切换响应丢失时通过只读核验同步状态。 */
  it('切换已保存但响应丢失时只读核验真实模型，不重复PATCH', async () => {
    const { panel, wrapper } = setup()
    await panel.open()
    panel.chat.contextUsage.value = usage
    let storedProfile = 'default'
    patched.mockImplementationOnce(async () => {
      storedProfile = 'codex'
      await Promise.resolve()
      throw new Error('response timeout after commit')
    })
    readBack.mockImplementationOnce(() =>
      Promise.resolve({
        ...detailOf([]),
        model_profile: storedProfile,
        reasoning_effort: 'high',
      }),
    )
    await panel.pickModel({ profile: 'codex', effort: '' })
    expect(patched).toHaveBeenCalledTimes(1)
    expect(readBack).toHaveBeenCalledTimes(2)
    expect(panel.choice.value).toEqual({ profile: 'codex', effort: 'high' })
    expect(panel.chat.contextUsage.value).toBeNull()
    expect(panel.isModelUnconfirmed.value).toBe(false)
    wrapper.unmount()
  })

  /** 验证核验失败时暂停发送并支持手动恢复核验。 */
  it('核验也失败时暂停发送，手动核验恢复而不重试写入，草稿保留', async () => {
    const advance = vi.fn(async function* () {
      await Promise.resolve()
      yield 'event: turn.done\ndata: {"reply":"完成"}\n\n'
    })
    setAiPorts({ advance })
    const { panel, wrapper } = setup()
    await panel.open()
    panel.compose.setDraft('这份草稿不能丢')
    panel.chat.contextUsage.value = usage
    patched.mockRejectedValueOnce(new Error('write outcome unknown'))
    readBack.mockRejectedValueOnce(new Error('read unavailable'))
    await panel.pickModel({ profile: 'codex', effort: '' })
    expect(panel.isModelUnconfirmed.value).toBe(true)
    expect(panel.isPickingModel.value).toBe(false)
    expect(panel.chat.contextUsage.value).toBeNull()
    await panel.chat.send('不能发送')
    expect(advance).not.toHaveBeenCalled()
    expect(panel.compose.draft.value).toBe('这份草稿不能丢')
    readBack.mockResolvedValueOnce({ ...detailOf([]), model_profile: 'codex' })
    await panel.verifyModel()
    expect(panel.isModelUnconfirmed.value).toBe(false)
    expect(panel.choice.value.profile).toBe('codex')
    expect(patched).toHaveBeenCalledTimes(1)
    await panel.chat.send('可以发送')
    expect(advance).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 验证切换未获确认时保留旧选择并提示错误。 */
  it('切换失败且未获确认时保留旧选择、作废旧用量并提示', async () => {
    patched.mockRejectedValue(new Error('模型切换连接失败'))
    const toast = useToast()
    toast.clear()
    const { panel, wrapper } = setup()
    await panel.open()
    panel.chat.contextUsage.value = usage
    await expect(
      panel.pickModel({ profile: 'codex', effort: '' }),
    ).resolves.toBeUndefined()
    expect(panel.choice.value.profile).toBe('default')
    expect(panel.chat.contextUsage.value).toBeNull()
    expect(panel.isModelUnconfirmed.value).toBe(true)
    expect(panel.isPickingModel.value).toBe(false)
    expect(
      toast.toasts.value.some((item) =>
        item.message.includes('模型切换连接失败'),
      ),
    ).toBe(true)
    wrapper.unmount()
  })

  /** 验证未确认状态允许重新选择模型恢复发送。 */
  it('未确认状态允许用户明确选择模型，成功后恢复发送资格', async () => {
    const { panel, wrapper } = setup()
    await panel.open()
    patched.mockRejectedValueOnce(new Error('write outcome unknown'))
    await panel.pickModel({ profile: 'codex', effort: '' })
    expect(panel.isModelUnconfirmed.value).toBe(true)
    patched.mockResolvedValueOnce(rowOf({ model_profile: 'third' }))
    await panel.pickModel({ profile: 'third', effort: '' })
    expect(panel.choice.value.profile).toBe('third')
    expect(panel.isModelUnconfirmed.value).toBe(false)
    expect(patched).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  /** 验证卸载或切会话时取消在途核验请求。 */
  it.each(['unmount', 'session-change'] as const)(
    '核验期间%s会取消读取，晚到结果不覆盖选择',
    async (action) => {
      const { panel, wrapper } = setup()
      await panel.open()
      /** 占位结算函数。 */
      let settle: (row: AssistantSessionDetail) => void = () => {}
      const signal = ref<AbortSignal | null>(null)
      readBack.mockImplementationOnce((_id: string, incoming?: AbortSignal) => {
        signal.value = incoming ?? null
        return new Promise<AssistantSessionDetail>((resolve) => {
          settle = resolve
        })
      })
      patched.mockRejectedValueOnce(new Error('write outcome unknown'))
      const switching = panel.pickModel({ profile: 'codex', effort: '' })
      await vi.waitFor(() => expect(readBack).toHaveBeenCalledTimes(2))
      if (action === 'unmount') wrapper.unmount()
      else panel.sessionId.value = 's2'
      expect(signal.value?.aborted).toBe(true)
      settle({ ...detailOf([]), model_profile: 'codex' })
      await switching
      expect(panel.choice.value.profile).toBe('default')
      if (action !== 'unmount') wrapper.unmount()
    },
  )

  /** 验证缺少明确模型的读取结果不会解除未确认态。 */
  it('无明确模型的读取结果不能解除未确认状态', async () => {
    const { panel, wrapper } = setup()
    await panel.open()
    patched.mockRejectedValueOnce(new Error('write outcome unknown'))
    readBack.mockResolvedValueOnce(detailOf([]))
    await panel.pickModel({ profile: 'codex', effort: '' })
    expect(panel.isModelUnconfirmed.value).toBe(true)
    expect(panel.choice.value.profile).toBe('default')
    wrapper.unmount()
  })

  /** 验证卸载后到达的切换确认不会更新面板。 */
  it('卸载后到达的切换确认不更新已销毁面板', async () => {
    /** 占位结算函数。 */
    let settle: (row: AssistantSession) => void = () => {}
    patched.mockImplementation(
      () =>
        new Promise<AssistantSession>((resolve) => {
          settle = resolve
        }),
    )
    const { panel, wrapper } = setup()
    await panel.open()
    panel.chat.contextUsage.value = usage
    const switching = panel.pickModel({ profile: 'codex', effort: '' })
    wrapper.unmount()
    settle(rowOf({ model_profile: 'codex' }))
    await switching
    expect(panel.choice.value.profile).toBe('default')
    expect(panel.chat.contextUsage.value).toEqual(usage)
    await panel.chat.send('卸载后不能发送')
    expect(panel.chat.entries.value).toHaveLength(0)
  })

  /** 验证未创建会话时仅更新本地模型选择。 */
  it('尚未创建会话时允许改本地选择，不发PATCH', async () => {
    const { panel, wrapper } = setup()
    await panel.pickModel({ profile: 'codex', effort: 'high' })
    expect(patched).not.toHaveBeenCalled()
    expect(panel.choice.value).toEqual({ profile: 'codex', effort: 'high' })
    wrapper.unmount()
  })

  /** 验证缺少服务端确认时保留旧选择并标记未确认。 */
  it('没有服务端确认时保留旧选择并标记未确认，不再展示旧用量', async () => {
    patched.mockResolvedValue(null)
    const { panel, wrapper } = setup()
    await panel.open()
    panel.chat.contextUsage.value = usage
    await panel.pickModel({ profile: 'codex', effort: '' })
    expect(panel.choice.value.profile).toBe('default')
    expect(panel.chat.contextUsage.value).toBeNull()
    expect(panel.isModelUnconfirmed.value).toBe(true)
    expect(panel.isPickingModel.value).toBe(false)
    wrapper.unmount()
  })

  /** 验证切换会话后忽略旧会话的切换确认。 */
  it('会话被替换后忽略上一会话的切换响应', async () => {
    /** 占位结算函数。 */
    let settle: (row: AssistantSession) => void = () => {}
    patched.mockImplementation(
      () =>
        new Promise<AssistantSession>((resolve) => {
          settle = resolve
        }),
    )
    const { panel, wrapper } = setup()
    await panel.open()
    panel.chat.contextUsage.value = usage
    const switching = panel.pickModel({ profile: 'codex', effort: '' })
    panel.sessionId.value = 's2'
    settle(rowOf({ model_profile: 'codex' }))
    await switching
    expect(panel.choice.value.profile).toBe('default')
    expect(panel.chat.contextUsage.value).toEqual(usage)
    expect(panel.isPickingModel.value).toBe(false)
    wrapper.unmount()
  })

  /** 验证非 Error 切换失败有提示且卸载后不再提示。 */
  it('非Error切换失败给出说明，卸载后的失败不再提示', async () => {
    patched.mockRejectedValueOnce('connection lost')
    const toast = useToast()
    toast.clear()
    const { panel, wrapper } = setup()
    await panel.open()
    await panel.pickModel({ profile: 'codex', effort: '' })
    expect(
      toast.toasts.value.some((item) => item.message.includes('模型切换失败')),
    ).toBe(true)
    /** 占位失败函数。 */
    let reject: (reason: Error) => void = () => {}
    patched.mockImplementation(
      () =>
        new Promise<AssistantSession>((_resolve, fail) => {
          reject = fail
        }),
    )
    const switching = panel.pickModel({ profile: 'codex', effort: '' })
    const previousMessages = toast.toasts.value.map((item) => item.message)
    wrapper.unmount()
    reject(new Error('过期错误'))
    await switching
    expect(toast.toasts.value.map((item) => item.message)).toEqual(
      previousMessages,
    )
  })

  /** 挂载包含缓存与非缓存页签的测试宿主。 */
  function mountKeepAliveTabs() {
    const panels: Record<string, AiPanel> = {}
    /**
     * 构造单个页签组件。
     * @param id 页签标识
     * @param label 工作面名称
     */
    const makeTab = (id: string, label: string) =>
      defineComponent({
        name: `Tab_${id}`,
        /** 注册该页签的助手面板。 */
        setup() {
          panels[id] = useAiPanel({
            surface: () => ({ ...surface(), label }),
            refId: () => id,
          })
          return () => h('div', id)
        },
      })
    const TabA = makeTab('a', '大屏A')
    const TabB = makeTab('b', '大屏B')
    const TabC = makeTab('c', '采集页')
    const current = ref<'a' | 'b' | 'c'>('a')
    const Host = defineComponent({
      /** 渲染当前激活页签。 */
      setup() {
        return () =>
          current.value === 'c'
            ? h(TabC)
            : h(KeepAlive, null, {
                default: () => (current.value === 'a' ? h(TabA) : h(TabB)),
              })
      },
    })
    return { panels, current, wrapper: mount(Host) }
  }

  /** 验证页签切换与卸载后提问仍路由给当前页签。 */
  it('KeepAlive 切回缓存页签或非缓存页签卸载后仍把 user.ask 路由给当前页签', async () => {
    const { panels, current, wrapper } = mountKeepAliveTabs()

    current.value = 'b'
    await nextTick()
    current.value = 'a'
    await nextTick()
    const ask1 = askUser({
      question: '确认修改点位？',
      options: [
        { value: 'yes', label: '确认' },
        { value: 'no', label: '取消' },
      ],
      allow_multiple: false,
      allow_free_text: false,
      free_text_label: null,
    })
    expect(panels['a']?.chat.isAsking.value).toBe(true)
    expect(panels['b']?.chat.isAsking.value).toBe(false)
    const entry1 = panels['a']?.chat.entries.value.find(
      (one) => one.role === 'ask',
    )
    expect(entry1?.role).toBe('ask')
    if (entry1?.role === 'ask') {
      panels['a']?.chat.answerAsk(entry1.id, {
        picked: ['yes'],
        free_text: null,
        is_cancelled: false,
      })
    }
    await expect(ask1).resolves.toMatchObject({
      picked: ['yes'],
      is_cancelled: false,
    })

    current.value = 'c'
    await nextTick()
    current.value = 'a'
    await nextTick()
    const ask2 = askUser({
      question: '继续执行吗？',
      options: [
        { value: 'ok', label: '继续' },
        { value: 'stop', label: '停止' },
      ],
      allow_multiple: false,
      allow_free_text: false,
      free_text_label: null,
    })
    expect(panels['a']?.chat.isAsking.value).toBe(true)
    panels['a']?.chat.stop()
    await expect(ask2).resolves.toMatchObject({ is_cancelled: true })
    wrapper.unmount()
  })
})

/** 验证清空对话重置会话及打开过程卸载防护。 */
describe('清空对话与卸载防护', () => {
  /** 验证清空对话会重置会话标识，收起再开不复活旧历史且后续发言新建会话。 */
  it('清空对话重置 sessionId，重开不复活旧对话且下一条消息使用新会话', async () => {
    const advance = vi.fn(async function* () {
      await Promise.resolve()
      yield 'event: turn.done\ndata: {"reply":"新会话回复"}\n\n'
    })
    setAiPorts({ advance })
    created
      .mockResolvedValueOnce(rowOf({ id: 's1' }))
      .mockResolvedValueOnce(rowOf({ id: 's2' }))
      .mockResolvedValueOnce(rowOf({ id: 's3' }))
    readBack
      .mockResolvedValueOnce(detailOf([said('user', '旧问题', 1)]))
      .mockResolvedValueOnce({ ...detailOf([]), id: 's2' })

    const ctx = setup()
    await ctx.panel.open()
    expect(ctx.panel.sessionId.value).toBe('s1')
    expect(ctx.panel.chat.entries.value.map((one) => one.text)).toEqual([
      '旧问题',
    ])

    ctx.panel.chat.clear()
    expect(ctx.panel.chat.entries.value).toEqual([])
    expect(ctx.panel.sessionId.value).toBeNull()

    ctx.panel.close()
    await ctx.panel.open()
    expect(ctx.panel.sessionId.value).toBe('s2')
    expect(ctx.panel.chat.entries.value).toEqual([])

    ctx.panel.chat.clear()
    expect(ctx.panel.sessionId.value).toBeNull()
    await ctx.panel.chat.send('开启新上下文')
    expect(ctx.panel.sessionId.value).toBe('s3')
    expect(advance).toHaveBeenCalledWith(
      's3',
      expect.objectContaining({ user_text: '开启新上下文' }),
      expect.any(AbortSignal),
    )
    ctx.wrapper.unmount()
  })

  /** 验证在异步创建会话返回前卸载组件时不再写入状态或打开面板。 */
  it('open 异步创建会话返回前组件已卸载时丢弃结果且不触发回放', async () => {
    let settleCreate!: (row: AssistantSession) => void
    created.mockImplementationOnce(
      () =>
        new Promise<AssistantSession>((resolve) => {
          settleCreate = resolve
        }),
    )

    const ctx = setup()
    const opening = ctx.panel.open()
    ctx.wrapper.unmount()
    settleCreate(rowOf({ id: 's-late' }))
    await opening

    expect(ctx.panel.sessionId.value).toBeNull()
    expect(ctx.panel.isOpen.value).toBe(false)
    expect(readBack).not.toHaveBeenCalled()
  })
})

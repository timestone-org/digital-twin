/**
 * @fileoverview 知识库对话页的会话管理、消息收发、标题栏与语音输入测试。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { DtResizableLayout, useToast } from '@dt/ui'
import type {
  KnowledgeChatSession,
  KnowledgeChatSessionDetail,
} from '@dt/contracts'

import type { KnowledgeCapability } from '@/api/knowledge'
import KnowledgeChatPage from '@/pages/KnowledgeChat/index.vue'
import ChatPanel from '@/pages/KnowledgeChat/components/ChatPanel.vue'
import KnowledgeChatComposer from '@/pages/KnowledgeChat/components/KnowledgeChatComposer.vue'
import ChatSessionList from '@/pages/KnowledgeChat/components/ChatSessionList.vue'
import { useAuthStore } from '@/stores/auth'

const api = vi.hoisted(() => ({
  listSessions: vi.fn(),
  createSession: vi.fn(),
  readSession: vi.fn(),
  renameSession: vi.fn(),
  archiveSession: vi.fn(),
  deleteSession: vi.fn(),
  advanceTurn: vi.fn(),
}))

vi.mock('@/api/knowledgeChat', () => api)

const knowledgeApi = vi.hoisted(() => ({ readCapability: vi.fn() }))

vi.mock('@/api/knowledge', () => knowledgeApi)

const mic = vi.hoisted(() => ({
  onFrame: null as ((frame: ArrayBuffer) => void) | null,
  stop: vi.fn(),
}))

vi.mock('@/features/speech/pcmCapture', () => ({
  startPcmCapture: (onFrame: (frame: ArrayBuffer) => void) => {
    mic.onFrame = onFrame
    return Promise.resolve({ stop: mic.stop })
  },
}))

/** 事件监听器回调类型。 */
type Listener = (event: unknown) => void

/** 记录构造与发送数据的模拟 WebSocket 实现。 */
class FakeSocket {
  static instances: FakeSocket[] = []
  static readonly OPEN = 1 // 连接已打开状态

  readyState = FakeSocket.OPEN
  sent: (string | ArrayBuffer)[] = []
  private listeners = new Map<string, Listener[]>()

  /**
   * 构造模拟连接实例并登记到实例列表。
   * @param url 连接地址
   * @param protocols 子协议列表
   */
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.instances.push(this)
  }

  /**
   * 注册指定事件类型的监听回调。
   * @param type 事件类型
   * @param handler 监听回调函数
   */
  addEventListener(type: string, handler: Listener): void {
    const bucket = this.listeners.get(type) ?? []
    bucket.push(handler)
    this.listeners.set(type, bucket)
  }

  /**
   * 记录发送的消息载荷。
   * @param data 待发送文本或二进制数据
   */
  send(data: string | ArrayBuffer): void {
    this.sent.push(data)
  }

  /** 关闭模拟连接并触发关闭事件。 */
  close(): void {
    this.emit('close', { code: 1000 })
  }

  /**
   * 触发指定事件类型的全部监听回调。
   * @param type 事件类型
   * @param event 事件对象
   */
  emit(type: string, event: unknown = {}): void {
    for (const handler of this.listeners.get(type) ?? []) handler(event)
  }
}

/**
 * 向最新建立的模拟语音连接推送一条消息。
 * @param body 消息载荷对象
 */
function hear(body: unknown): void {
  const socket = FakeSocket.instances.at(-1)
  if (socket === undefined) throw new Error('还没有建立过语音连接')
  socket.emit('message', { data: JSON.stringify(body) })
}

/**
 * 构造示例知识库能力配置。
 * @param isAsrEnabled 是否启用语音识别
 */
function capabilityOf(isAsrEnabled: boolean): KnowledgeCapability {
  return {
    isEmbeddingEnabled: true,
    isModelEnabled: true,
    isAsrEnabled,
    sourceKinds: [],
    strategies: ['naive', 'hybrid', 'agentic'],
    readyStrategies: ['naive', 'hybrid', 'agentic'],
    acceptedSuffixes: ['.md', '.docx'],
    index: { vector: 'pgvector', keyword: 'trgm', reason: '' },
    rerank: {
      isEnabled: false,
      model: '',
      reason: '还没给「知识库重排」分配模型',
    },
  }
}

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/knowledge/chat', query: {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

const confirmSpy = vi.fn<() => Promise<boolean>>()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return { ...actual, useConfirm: () => ({ ask: confirmSpy }) }
})

/**
 * 构造示例对话会话对象。
 * @param id 会话标识
 * @param title 会话标题
 */
function sessionOf(id: string, title = ''): KnowledgeChatSession {
  return {
    id,
    user_id: 'u1',
    title,
    base_scope: null,
    is_archived: false,
    row_version: 1,
    last_error: null,
    created_at: '2026-09-02T00:00:00.000Z',
    updated_at: '2026-09-02T00:00:00.000Z',
  }
}

/**
 * 构造包含单条用户消息的会话详情对象。
 * @param id 会话标识
 * @param said 用户消息内容
 */
function detailOf(id: string, said: string): KnowledgeChatSessionDetail {
  return {
    ...sessionOf(id),
    messages: [
      {
        id: `${id}-m1`,
        session_id: id,
        seq: 1,
        role: 'user',
        content_json: { text: said },
        usage_json: null,
        steps: [],
        citations: [],
        created_at: '',
      },
    ],
  }
}

/**
 * 序列化一条 SSE 事件帧文本。
 * @param name 事件名称
 * @param body 事件数据对象
 */
function frame(name: string, body: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(body)}\n\n`
}

/**
 * 生成仅包含完成帧的异步回复流。
 * @param text 回复文本
 */
async function* reply(text: string): AsyncGenerator<string> {
  await Promise.resolve()
  yield frame('turn.done', { reply: text })
}

/** 设置当前测试环境为已登录用户。 */
function signIn(): void {
  const auth = useAuthStore()
  auth.user = {
    id: 'u1',
    username: 'demo-user',
    permissions: ['knowledge:use'],
    role_permissions: ['knowledge:use'],
  } as never
  auth.accessToken = 'token'
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.resetAllMocks()
  api.listSessions.mockResolvedValue([sessionOf('s1', '锅炉那几台')])
  api.readSession.mockResolvedValue(detailOf('s1', '早先问过'))
  api.advanceTurn.mockImplementation(() => reply('上限 65 ℃ [1]'))
  knowledgeApi.readCapability.mockResolvedValue(capabilityOf(false))
  FakeSocket.instances = []
  mic.onFrame = null
  vi.stubGlobal('WebSocket', FakeSocket)
})

enableAutoUnmount(afterEach)

afterEach(() => {
  useToast().clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** 挂载知识库对话页面并等待初始异步请求完成。 */
async function render() {
  signIn()
  const wrapper = mount(KnowledgeChatPage)
  await flushPromises()
  return wrapper
}

/** 首屏布局与初始展示相关测试。 */
describe('首屏', () => {
  /** 验证对话列表与内容区接入可调整布局并保存尺寸。 */
  it('对话列表与内容区接入可调整布局并保存各自尺寸', async () => {
    const wrapper = await render()
    const layout = wrapper.getComponent(DtResizableLayout)
    expect(layout.props('storageKey')).toBe('dt.knowledge-chat.layout')
    expect(layout.props('stackAt')).toBe(1000)
    expect(layout.props('panes')).toMatchObject([
      { id: 'sessions' },
      { id: 'chat' },
    ])
    expect(wrapper.get('main aside').text()).toContain('锅炉那几台')
    expect(wrapper.getComponent(ChatPanel).text()).toContain(
      '可检索知识库资料、查询实时与历史点位',
    )
  })

  /** 验证首屏展示会话列表且不自动选中任意会话。 */
  it('列出对话，不自动选中任何一个', async () => {
    const wrapper = await render()

    expect(wrapper.text()).toContain('锅炉那几台')
    expect(api.readSession).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('可检索知识库资料、查询实时与历史点位')
  })

  /** 验证无标题会话展示默认占位名称。 */
  it('没标题的对话显示建立时刻而不是空白', async () => {
    api.listSessions.mockResolvedValue([sessionOf('s2')])

    const wrapper = await render()

    expect(wrapper.text()).toContain('未命名')
  })

  /** 验证收到自动命名事件后就地更新会话标题而不重新拉取列表。 */
  it('服务端自动起名之后就地改清单那一行，不重拉清单', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
    api.readSession.mockResolvedValue({ ...sessionOf('s9'), messages: [] })
    api.advanceTurn.mockImplementation(async function* () {
      await Promise.resolve()
      yield frame('session_titled', { title: '冷却水上限', row_version: 2 })
      yield frame('turn.done', { reply: '上限 65 ℃' })
    })
    const wrapper = await render()
    const listed = api.listSessions.mock.calls.length

    await wrapper.find('textarea').setValue('上限多少')
    await wrapper.find('button[aria-label="发送"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('button[title="冷却水上限"]').exists()).toBe(true)
    expect(api.listSessions.mock.calls).toHaveLength(listed)
  })

  /** 验证自动命名事件携带空标题时保持列表原有显示。 */
  it('自动起名那一帧标题是空的就不动清单', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
    api.readSession.mockResolvedValue({ ...sessionOf('s9'), messages: [] })
    api.advanceTurn.mockImplementation(async function* () {
      await Promise.resolve()
      yield frame('session_titled', { title: '', row_version: 2 })
      yield frame('turn.done', { reply: '上限 65 ℃' })
    })
    const wrapper = await render()

    await wrapper.find('textarea').setValue('上限多少')
    await wrapper.find('button[aria-label="发送"]').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('未命名')
  })

  /** 验证会话列表为空时展示空态引导提示。 */
  it('一个对话都没有时空态说清第一句怎么发', async () => {
    api.listSessions.mockResolvedValue([])

    const wrapper = await render()

    expect(wrapper.text()).toContain('暂无对话记录')
    expect(wrapper.text()).toContain('发送消息后将自动创建对话')
  })
})

/** 左栏加载状态相关测试。 */
describe('左栏加载态', () => {
  /** 验证会话列表加载期间不展示暂无对话提示。 */
  it('清单还在取时不闪「还没有对话」', async () => {
    api.listSessions.mockReturnValue(new Promise(() => undefined))
    const wrapper = await render()
    expect(wrapper.find('main aside').text()).not.toContain('暂无对话记录')
  })
})

/** 切换会话相关测试。 */
describe('切对话', () => {
  /** 验证点击会话项后加载并回放其历史消息。 */
  it('点一个就回放它的历史', async () => {
    const wrapper = await render()

    await wrapper.find('button[title="锅炉那几台"]').trigger('click')
    await flushPromises()

    expect(api.readSession.mock.calls[0]?.[0]).toBe('s1')
    expect(wrapper.text()).toContain('早先问过')
  })

  /** 验证重复点击当前已选会话不会重新请求历史。 */
  it('再点一下已选中的那条不重放、不打断正在跑的回合', async () => {
    const wrapper = await render()

    await wrapper.find('button[title="锅炉那几台"]').trigger('click')
    await flushPromises()
    await wrapper.find('button[title="锅炉那几台"]').trigger('click')
    await flushPromises()

    expect(api.readSession).toHaveBeenCalledTimes(1)
  })

  /** 验证迟到的旧会话详情不会覆盖后选择的会话内容。 */
  it('慢回来的那一次不许盖后选的', async () => {
    api.listSessions.mockResolvedValue([
      sessionOf('s1', '甲'),
      sessionOf('s2', '乙'),
    ])
    /** 释放首个会话详情请求。 */
    let releaseFirst: (value: KnowledgeChatSessionDetail) => void = () =>
      undefined
    api.readSession
      .mockImplementationOnce(
        () =>
          new Promise<KnowledgeChatSessionDetail>((resolve) => {
            releaseFirst = resolve
          }),
      )
      .mockResolvedValueOnce(detailOf('s2', '乙的历史'))
    const wrapper = await render()

    await wrapper.find('button[title="甲"]').trigger('click')
    await wrapper.find('button[title="乙"]').trigger('click')
    await flushPromises()
    releaseFirst(detailOf('s1', '甲的历史'))
    await flushPromises()

    expect(wrapper.text()).toContain('乙的历史')
    expect(wrapper.text()).not.toContain('甲的历史')
  })
})

/** 发送消息与新建会话相关测试。 */
describe('发一句', () => {
  /** 验证从历史会话切回新对话时不提前创建空会话。 */
  it('从历史会话回到新对话不创建空记录', async () => {
    const wrapper = await render()
    await wrapper.get('button[title="锅炉那几台"]').trigger('click')
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((one) => one.text() === '新对话')
      ?.trigger('click')
    await flushPromises()
    expect(api.createSession).not.toHaveBeenCalled()
    expect(wrapper.get('.chat-panel__where').text()).toBe('新对话')
    expect(wrapper.text()).not.toContain('早先问过')
    expect(
      wrapper
        .getComponent(ChatSessionList)
        .findAll('button[title="锅炉那几台"]'),
    ).toHaveLength(1)
  })

  /** 验证首轮失败时不加入会话列表并在重发时复用同一会话。 */
  it('首轮失败不加入列表，再次发送复用同一会话', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
    api.advanceTurn.mockImplementationOnce(async function* () {
      await Promise.resolve()
      yield frame('error', { message: '模型暂时不可用' })
    })
    const wrapper = await render()
    await wrapper.get('textarea').setValue('上限多少')
    await wrapper.get('button[aria-label="发送"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('模型暂时不可用')
    expect(wrapper.getComponent(ChatSessionList).text()).toContain(
      '暂无对话记录',
    )
    await wrapper.get('textarea').setValue('请再试一次')
    await wrapper.get('button[aria-label="发送"]').trigger('click')
    await flushPromises()
    expect(api.createSession).toHaveBeenCalledTimes(1)
    expect(wrapper.getComponent(ChatSessionList).text()).toContain('未命名')
  })

  /** 验证首轮请求途中返回新对话后忽略迟到的完成事件。 */
  it('首轮过程中回到新对话，迟到的完成事件不能添加记录', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
    /** 结束模拟的首轮流式响应。 */
    let finish: () => void = () => undefined
    const done = new Promise<void>((resolve) => {
      finish = resolve
    })
    api.advanceTurn.mockImplementation(async function* () {
      await done
      yield frame('session_titled', { title: '迟到标题', row_version: 2 })
      yield frame('turn.done', { reply: '迟到答复' })
    })
    const wrapper = await render()
    await wrapper.get('textarea').setValue('上限多少')
    await wrapper.get('button[aria-label="发送"]').trigger('click')
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((one) => one.text() === '新对话')
      ?.trigger('click')
    finish()
    await flushPromises()
    expect(wrapper.get('.chat-panel__where').text()).toBe('新对话')
    expect(wrapper.getComponent(ChatSessionList).text()).toContain(
      '暂无对话记录',
    )
    expect(wrapper.text()).not.toContain('迟到')
  })

  /** 验证重复点击新对话保持草稿内容且不创建记录。 */
  it('重复点击新对话只保持空白草稿，不创建记录', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
    const wrapper = await render()
    await wrapper.get('textarea').setValue('尚未发送的问题')
    const create = wrapper
      .findAll('button')
      .find((one) => one.text() === '新对话')
    await create?.trigger('click')
    await create?.trigger('click')
    await flushPromises()
    expect(api.createSession).not.toHaveBeenCalled()
    expect(wrapper.getComponent(ChatSessionList).text()).toContain(
      '暂无对话记录',
    )
    expect(wrapper.get('textarea').element.value).toBe('尚未发送的问题')
  })

  /** 验证首轮完成后才加入会话列表并保留期间收到的标题。 */
  it('首轮完成才加入列表，之前收到的标题也保留下来', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
    /** 结束模拟的首轮流式响应。 */
    let finish: () => void = () => undefined
    const done = new Promise<void>((resolve) => {
      finish = resolve
    })
    api.advanceTurn.mockImplementation(async function* () {
      yield frame('session_titled', { title: '冷却水上限', row_version: 2 })
      await done
      yield frame('turn.done', { reply: '上限 65 ℃' })
    })
    const wrapper = await render()
    await wrapper.get('textarea').setValue('上限多少')
    await wrapper.get('button[aria-label="发送"]').trigger('click')
    await flushPromises()
    expect(wrapper.getComponent(ChatSessionList).text()).toContain(
      '暂无对话记录',
    )
    finish()
    await flushPromises()
    expect(
      wrapper
        .getComponent(ChatSessionList)
        .findAll('button[title="冷却水上限"]'),
    ).toHaveLength(1)
    expect(api.readSession).not.toHaveBeenCalled()
  })

  /** 验证创建会话期间切换至旧会话后不会发送迟到的首条消息。 */
  it('创建请求返回前切到旧会话，不发送迟到的首句', async () => {
    /** 解析模拟的创建会话请求。 */
    let finish: (session: KnowledgeChatSession) => void = () => undefined
    api.createSession.mockImplementation(
      () =>
        new Promise<KnowledgeChatSession>((resolve) => {
          finish = resolve
        }),
    )
    const wrapper = await render()
    await wrapper.get('textarea').setValue('新的问题')
    await wrapper.get('button[aria-label="发送"]').trigger('click')
    await wrapper.get('button[title="锅炉那几台"]').trigger('click')
    await flushPromises()
    finish(sessionOf('s9'))
    await flushPromises()
    expect(api.advanceTurn).not.toHaveBeenCalled()
    expect(wrapper.get('.chat-panel__where').text()).toBe('锅炉那几台')
    expect(wrapper.text()).toContain('早先问过')
  })

  /** 验证无会话时发送消息会自动创建会话再提交问题。 */
  it('没有对话时先自动建一个再发', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
    api.readSession.mockResolvedValue({ ...sessionOf('s9'), messages: [] })
    const wrapper = await render()

    await wrapper.find('textarea').setValue('上限多少')
    await wrapper.find('button[aria-label="发送"]').trigger('click')
    await flushPromises()

    expect(api.createSession).toHaveBeenCalledTimes(1)
    expect(api.advanceTurn.mock.calls[0]?.[0]).toBe('s9')
    expect(wrapper.text()).toContain('上限 65 ℃')
  })

  /** 验证输入法组合态下按 Enter 不发送消息，普通 Enter 正常发送。 */
  it('普通 Enter 发送，IME 选字中的 Enter 不发送', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
    api.readSession.mockResolvedValue({ ...sessionOf('s9'), messages: [] })
    const wrapper = await render()

    await wrapper.find('textarea').setValue('shang xian')
    await wrapper
      .find('textarea')
      .trigger('keydown', { key: 'Enter', isComposing: true })
    await flushPromises()
    expect(api.advanceTurn).not.toHaveBeenCalled()

    await wrapper.find('textarea').setValue('上限多少')
    await wrapper.find('textarea').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(api.advanceTurn).toHaveBeenCalledTimes(1)
  })

  /** 验证临时推理强度仅对下一次提问生效。 */
  it('首次提问使用临时强度，下一次回到模型默认', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
    api.readSession.mockResolvedValue({ ...sessionOf('s9'), messages: [] })
    const wrapper = await render()
    wrapper
      .getComponent(KnowledgeChatComposer)
      .vm.$emit('update:effort', 'high')
    await flushPromises()
    for (const question of ['第一次', '第二次']) {
      await wrapper.get('textarea').setValue(question)
      await wrapper.get('button[aria-label="发送"]').trigger('click')
      await flushPromises()
    }
    expect(api.advanceTurn.mock.calls[0]?.[1]).toHaveProperty(
      'reasoning_effort',
      'high',
    )
    expect(api.advanceTurn.mock.calls[1]?.[1]).not.toHaveProperty(
      'reasoning_effort',
    )
  })

  /** 验证发送请求时声明客户端支持的工具且不附带工作面字段。 */
  it('信封里自报反问和采集工具，没有工作面', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
    api.readSession.mockResolvedValue({ ...sessionOf('s9'), messages: [] })
    const wrapper = await render()

    await wrapper.find('textarea').setValue('上限多少')
    await wrapper.find('button[aria-label="发送"]').trigger('click')
    await flushPromises()

    const body = api.advanceTurn.mock.calls[0]?.[1] as Record<string, unknown>
    expect(body).not.toHaveProperty('reasoning_effort')
    expect(body.client_tools).toEqual([
      'user.ask',
      'collect.search_points',
      'collect.watch_point',
      'collect.query_history',
      'diagram.render',
      'chart.render',
    ])
    expect(body).not.toHaveProperty('surface_kind')
  })

  /** 验证点击空态推荐问题直接发起提问。 */
  it('空态的开场句点了直接发出去', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
    api.readSession.mockResolvedValue({ ...sessionOf('s9'), messages: [] })
    const wrapper = await render()

    const starter = wrapper
      .findAll('button')
      .find((one) => one.text().includes('流程图'))
    await starter?.trigger('click')
    await flushPromises()

    expect(api.advanceTurn).toHaveBeenCalledTimes(1)
  })
})

/** 会话管理操作相关测试。 */
describe('管理对话', () => {
  /** 验证创建、归档与删除分别调用对应接口。 */
  it('建、改名、归档、删各打各的端点', async () => {
    api.createSession.mockResolvedValue(sessionOf('s9'))
    api.readSession.mockResolvedValue({ ...sessionOf('s9'), messages: [] })
    api.renameSession.mockResolvedValue(sessionOf('s1', '改了'))
    api.archiveSession.mockResolvedValue({
      ...sessionOf('s1'),
      is_archived: true,
    })
    api.deleteSession.mockResolvedValue(undefined)
    const wrapper = await render()

    await wrapper.find('button[aria-label="归档"]').trigger('click')
    await flushPromises()
    expect(api.archiveSession).toHaveBeenCalledWith('s1')
    expect(wrapper.text()).not.toContain('锅炉那几台')

    const buttons = wrapper.findAll('button')
    await buttons.find((one) => one.text() === '新对话')?.trigger('click')
    await wrapper.get('textarea').setValue('上限多少')
    await wrapper.get('button[aria-label="发送"]').trigger('click')
    await flushPromises()
    expect(api.createSession).toHaveBeenCalledTimes(1)

    confirmSpy.mockResolvedValue(true)
    await wrapper.find('button[aria-label="删除"]').trigger('click')
    await flushPromises()
    expect(api.deleteSession).toHaveBeenCalledWith('s9')
  })

  /** 验证删除会话前需二次确认且取消时不调用删除接口。 */
  it('删除要二次确认，取消就不打接口', async () => {
    api.deleteSession.mockResolvedValue(undefined)
    confirmSpy.mockResolvedValue(false)
    const wrapper = await render()

    await wrapper.find('button[aria-label="删除"]').trigger('click')
    await flushPromises()

    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(api.deleteSession).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('锅炉那几台')
  })

  /** 验证创建会话失败时展示服务端返回的原始错误信息。 */
  it('后端的那句原话原样摆出来', async () => {
    api.createSession.mockRejectedValue(new Error('这套部署没有接对话档'))
    const wrapper = await render()

    await wrapper.get('textarea').setValue('上限多少')
    await wrapper.get('button[aria-label="发送"]').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('这套部署没有接对话档')
  })
})

/** 面板标题栏与操作状态相关测试。 */
describe('面板标题栏', () => {
  /** 验证标题栏随会话选中状态显示新对话或会话标题。 */
  it('没选中时写「新对话」，选中后写它的名字', async () => {
    const wrapper = await render()
    expect(wrapper.find('.chat-panel__where').text()).toBe('新对话')

    await wrapper.find('button[title="锅炉那几台"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('.chat-panel__where').text()).toBe('锅炉那几台')
  })

  /** 验证回复生成期间展示回答中状态并在完成后移除。 */
  it('回合跑着时标出「回答中」，答完就撤', async () => {
    /** 释放模拟的回答流。 */
    let release: () => void = () => undefined
    api.advanceTurn.mockImplementation(async function* () {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      yield frame('turn.done', { reply: '好' })
    })
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
    api.readSession.mockResolvedValue({ ...sessionOf('s9'), messages: [] })
    const wrapper = await render()

    await wrapper.find('textarea').setValue('上限多少')
    await wrapper.find('button[aria-label="发送"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('回答中')
    expect(wrapper.get('.chat-panel__working[role="status"]').text()).toContain(
      '正在处理问题',
    )

    release()
    await flushPromises()
    expect(wrapper.text()).not.toContain('回答中')
    expect(wrapper.find('.chat-panel__working').exists()).toBe(false)
  })

  /** 验证点击顶栏新对话后重置为空白草稿并在下次提问时新建会话。 */
  it('答完一轮点顶栏「新对话」就回到空白草稿、不再接着旧会话', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
    api.readSession.mockResolvedValue({ ...sessionOf('s9'), messages: [] })
    const wrapper = await render()
    /** 查找顶栏新对话按钮。 */
    const newChat = () =>
      wrapper.findAll('button').find((one) => one.text() === '新对话')

    await wrapper.find('textarea').setValue('上限多少')
    await wrapper.find('button[aria-label="发送"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('上限 65 ℃')

    await newChat()?.trigger('click')
    await flushPromises()

    expect(wrapper.text()).not.toContain('上限 65 ℃')
    expect(wrapper.text()).toContain('可检索知识库资料、查询实时与历史点位')
    api.createSession.mockResolvedValue(sessionOf('s10'))
    await wrapper.find('textarea').setValue('再问一句')
    await wrapper.find('button[aria-label="发送"]').trigger('click')
    await flushPromises()
    expect(api.createSession).toHaveBeenCalledTimes(2)
  })

  /** 验证切换至已归档筛选页签时按归档参数拉取会话。 */
  it('切到「已归档」页签时按 isArchived=true 拉取归档会话', async () => {
    const wrapper = await render()
    api.listSessions.mockResolvedValueOnce([
      { ...sessionOf('s-arc', '历史归档'), is_archived: true },
    ])

    await wrapper
      .findAll('[data-test="session-archive-filter"] button')
      .find((btn) => btn.text().includes('已归档'))
      ?.trigger('click')
    await flushPromises()

    expect(api.listSessions).toHaveBeenLastCalledWith(true)
    expect(wrapper.text()).toContain('历史归档')
  })

  /** 验证快速切换已归档与进行中页签时晚到的旧列表不会覆盖新列表。 */
  it('快速切换已归档与进行中页签时旧列表响应晚到不覆盖最新列表', async () => {
    const wrapper = await render()
    let settleArchived!: (rows: KnowledgeChatSession[]) => void
    api.listSessions
      .mockImplementationOnce(
        () =>
          new Promise<KnowledgeChatSession[]>((resolve) => {
            settleArchived = resolve
          }),
      )
      .mockResolvedValueOnce([sessionOf('s-active', '最新进行中')])

    const tabs = wrapper.findAll('[data-test="session-archive-filter"] button')
    const archivedTab = tabs.find((btn) => btn.text().includes('已归档'))
    const activeTab = tabs.find((btn) => btn.text().includes('进行中'))

    await archivedTab?.trigger('click')
    await flushPromises()
    await activeTab?.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('最新进行中')
    settleArchived([
      { ...sessionOf('s-old-arc', '晚到的旧归档'), is_archived: true },
    ])
    await flushPromises()
    expect(wrapper.text()).toContain('最新进行中')
    expect(wrapper.text()).not.toContain('晚到的旧归档')
  })

  /** 验证会话重命名、归档与删除成功后均展示成功提示。 */
  it('会话重命名、归档与删除成功后提示对应成功消息', async () => {
    api.renameSession.mockResolvedValue(sessionOf('s1', '新标题'))
    api.archiveSession.mockResolvedValue({
      ...sessionOf('s1', '新标题'),
      is_archived: true,
    })
    api.deleteSession.mockResolvedValue(undefined)
    const wrapper = await render()

    wrapper.getComponent(ChatSessionList).vm.$emit('rename', 's1', '新标题')
    await flushPromises()
    expect(
      useToast().toasts.value.some(
        (one) => one.intent === 'success' && one.message === '已重命名对话',
      ),
    ).toBe(true)

    await wrapper.find('button[aria-label="归档"]').trigger('click')
    await flushPromises()
    expect(
      useToast().toasts.value.some(
        (one) => one.intent === 'success' && one.message === '已归档对话',
      ),
    ).toBe(true)

    api.listSessions.mockResolvedValueOnce([sessionOf('s2', '待删除对话')])
    const tabs = wrapper.findAll('[data-test="session-archive-filter"] button')
    await tabs.find((btn) => btn.text().includes('已归档'))?.trigger('click')
    await flushPromises()
    confirmSpy.mockResolvedValueOnce(true)
    await wrapper.find('button[aria-label="删除"]').trigger('click')
    await flushPromises()
    expect(
      useToast().toasts.value.some(
        (one) => one.intent === 'success' && one.message === '已删除对话',
      ),
    ).toBe(true)
  })
})

/** 语音输入接线与交互相关测试。 */
describe('语音输入', () => {
  /** 验证启用语音识别能力时显示麦克风按钮。 */
  it('接了语音识别才有麦克风键', async () => {
    knowledgeApi.readCapability.mockResolvedValue(capabilityOf(true))
    const wrapper = await render()

    expect(wrapper.find('button[aria-label="开始语音输入"]').exists()).toBe(
      true,
    )
  })

  /** 验证未启用语音识别能力时隐藏麦克风按钮。 */
  it('没接就没有那枚键', async () => {
    const wrapper = await render()

    expect(wrapper.find('button[aria-label="开始语音输入"]').exists()).toBe(
      false,
    )
  })

  /** 验证能力接口失败时隐藏语音入口且不影响正常对话。 */
  it('能力接口挂了不挡对话：没有键、也不报错', async () => {
    knowledgeApi.readCapability.mockRejectedValue(new Error('后端没起'))
    const wrapper = await render()

    expect(wrapper.find('button[aria-label="开始语音输入"]').exists()).toBe(
      false,
    )
    expect(
      wrapper.getComponent(ChatPanel).props('liveCardLimit'),
    ).toBeUndefined()
    expect(wrapper.text()).not.toContain('后端没起')
    expect(wrapper.text()).toContain('锅炉那几台')
  })

  /** 验证能力配置返回的实时卡片上限透传至对话面板。 */
  it('能力接口返回的实时卡片上限会传给对话面板并按上限激活最新卡片', async () => {
    knowledgeApi.readCapability.mockResolvedValue({
      ...capabilityOf(false),
      chatMaxActiveLiveCards: 2,
    })
    const wrapper = await render()
    const panel = wrapper.getComponent(ChatPanel)
    expect(panel.props('liveCardLimit')).toBe(2)
  })

  /** 验证语音转写结果写入草稿并在发送时作为提问文本提交。 */
  it('点麦克风说一句，转写进草稿，发出去的就是它', async () => {
    knowledgeApi.readCapability.mockResolvedValue(capabilityOf(true))
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
    api.readSession.mockResolvedValue({ ...sessionOf('s9'), messages: [] })
    const wrapper = await render()

    await wrapper.find('button[aria-label="开始语音输入"]').trigger('click')
    await flushPromises()
    hear({ type: 'system', event: 'ready' })
    hear({ type: 'data', payload: { stage: 'partial', text: '冷却水出口' } })
    await flushPromises()
    expect(wrapper.find<HTMLTextAreaElement>('textarea').element.value).toBe(
      '冷却水出口',
    )

    await wrapper.find('button[aria-label="结束语音输入"]').trigger('click')
    hear({
      type: 'data',
      payload: { stage: 'final', text: '冷却水出口温度的上限是多少？' },
    })
    hear({ type: 'system', event: 'done' })
    await flushPromises()
    expect(wrapper.text()).not.toContain('整理中')

    await wrapper.find('button[aria-label="发送"]').trigger('click')
    await flushPromises()

    const body = api.advanceTurn.mock.calls[0]?.[1] as Record<string, unknown>
    expect(body).not.toHaveProperty('reasoning_effort')
    expect(body.user_text).toBe('冷却水出口温度的上限是多少？')
  })
})

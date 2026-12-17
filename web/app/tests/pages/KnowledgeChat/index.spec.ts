/**
 * @fileoverview 知识库对话页的行为契约。
 *
 * ⚠ 最要紧的三条：没有对话时发第一句要**自动建一个**（进来就想问的人不该先找
 * 「新建」按钮）；切对话要回放它的历史且慢回来的那次不许盖后选的；出错把后端
 * 那句原话摆出来。另守语音输入的接线：接了才有麦克风键，说出来的话进草稿、
 * 发出去的就是它。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { DtResizableLayout } from '@dt/ui'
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

type Listener = (event: unknown) => void

/** 记下每次构造与发送的假 WebSocket（同 useSpeechInput 那份用例）。 */
class FakeSocket {
  static instances: FakeSocket[] = []
  static readonly OPEN = 1

  readyState = FakeSocket.OPEN
  sent: (string | ArrayBuffer)[] = []
  private listeners = new Map<string, Listener[]>()

  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.instances.push(this)
  }

  addEventListener(type: string, handler: Listener): void {
    const bucket = this.listeners.get(type) ?? []
    bucket.push(handler)
    this.listeners.set(type, bucket)
  }

  send(data: string | ArrayBuffer): void {
    this.sent.push(data)
  }

  close(): void {
    this.emit('close', { code: 1000 })
  }

  emit(type: string, event: unknown = {}): void {
    for (const handler of this.listeners.get(type) ?? []) handler(event)
  }
}

function hear(body: unknown): void {
  const socket = FakeSocket.instances.at(-1)
  if (socket === undefined) throw new Error('还没有建立过语音连接')
  socket.emit('message', { data: JSON.stringify(body) })
}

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

function frame(name: string, body: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(body)}\n\n`
}

async function* reply(text: string): AsyncGenerator<string> {
  await Promise.resolve()
  yield frame('turn.done', { reply: text })
}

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
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function render() {
  signIn()
  const wrapper = mount(KnowledgeChatPage)
  await flushPromises()
  return wrapper
}

describe('首屏', () => {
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
      '可检索知识库资料或查询实时数据',
    )
  })

  it('列出对话，不自动选中任何一个', async () => {
    const wrapper = await render()

    expect(wrapper.text()).toContain('锅炉那几台')
    expect(api.readSession).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('可检索知识库资料或查询实时数据')
  })

  it('没标题的对话显示建立时刻而不是空白', async () => {
    api.listSessions.mockResolvedValue([sessionOf('s2')])

    const wrapper = await render()

    expect(wrapper.text()).toContain('未命名')
  })

  it('服务端自动起名之后就地改清单那一行，不重拉清单', async () => {
    // ⚠ 不重拉：重拉会把此刻的滚动位置与选中态一起抖一下，而 `session_titled`
    // 那一帧带的信息已经够改那一行了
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

  it('自动起名那一帧标题是空的就不动清单', async () => {
    // ⚠ 空标题要挡在页面之外：清单那一行会被改成空白，而它本来显示的是
    // 「未命名 · 建立时刻」，比空白有用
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

  it('一个对话都没有时空态说清第一句怎么发', async () => {
    api.listSessions.mockResolvedValue([])

    const wrapper = await render()

    expect(wrapper.text()).toContain('暂无对话记录')
    expect(wrapper.text()).toContain('发送消息后将自动创建对话')
  })
})

describe('左栏加载态', () => {
  it('清单还在取时不闪「还没有对话」', async () => {
    api.listSessions.mockReturnValue(new Promise(() => undefined))
    const wrapper = await render()
    expect(wrapper.find('main aside').text()).not.toContain('暂无对话记录')
  })
})

describe('切对话', () => {
  it('点一个就回放它的历史', async () => {
    const wrapper = await render()

    await wrapper.find('button[title="锅炉那几台"]').trigger('click')
    await flushPromises()

    expect(api.readSession.mock.calls[0]?.[0]).toBe('s1')
    expect(wrapper.text()).toContain('早先问过')
  })

  it('再点一下已选中的那条不重放、不打断正在跑的回合', async () => {
    const wrapper = await render()

    await wrapper.find('button[title="锅炉那几台"]').trigger('click')
    await flushPromises()
    await wrapper.find('button[title="锅炉那几台"]').trigger('click')
    await flushPromises()

    expect(api.readSession).toHaveBeenCalledTimes(1)
  })

  it('慢回来的那一次不许盖后选的', async () => {
    // ⚠ 不防的话，时间线上是上一个对话的历史而标题是这一个的
    api.listSessions.mockResolvedValue([
      sessionOf('s1', '甲'),
      sessionOf('s2', '乙'),
    ])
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

describe('发一句', () => {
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

  it('首轮过程中回到新对话，迟到的完成事件不能添加记录', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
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

  it('首轮完成才加入列表，之前收到的标题也保留下来', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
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

  it('创建请求返回前切到旧会话，不发送迟到的首句', async () => {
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

  it('普通 Enter 发送，IME 选字中的 Enter 不发送', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
    api.readSession.mockResolvedValue({ ...sessionOf('s9'), messages: [] })
    const wrapper = await render()

    // ⚠ 选字那一下也是 Enter：不认 isComposing 就会把半截拼音发出去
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
    ])
    expect(body).not.toHaveProperty('surface_kind')
  })

  it('空态的开场句点了直接发出去', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
    api.readSession.mockResolvedValue({ ...sessionOf('s9'), messages: [] })
    const wrapper = await render()

    const starter = wrapper
      .findAll('button')
      .find((one) => one.text().includes('润滑周期'))
    await starter?.trigger('click')
    await flushPromises()

    expect(api.advanceTurn).toHaveBeenCalledTimes(1)
  })
})

describe('管理对话', () => {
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

    // ⚠ vi.resetAllMocks 会把确认桩清成 undefined，要「确定」的用例每条自己置位
    confirmSpy.mockResolvedValue(true)
    await wrapper.find('button[aria-label="删除"]').trigger('click')
    await flushPromises()
    expect(api.deleteSession).toHaveBeenCalledWith('s9')
  })

  it('删除要二次确认，取消就不打接口', async () => {
    // ⚠ 问答记录跟着一起没，没有确认框的话误点一下就全没了
    api.deleteSession.mockResolvedValue(undefined)
    confirmSpy.mockResolvedValue(false)
    const wrapper = await render()

    await wrapper.find('button[aria-label="删除"]').trigger('click')
    await flushPromises()

    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(api.deleteSession).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('锅炉那几台')
  })

  it('后端的那句原话原样摆出来', async () => {
    api.createSession.mockRejectedValue(new Error('这套部署没有接对话档'))
    const wrapper = await render()

    await wrapper.get('textarea').setValue('上限多少')
    await wrapper.get('button[aria-label="发送"]').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('这套部署没有接对话档')
  })
})

describe('面板标题栏', () => {
  it('没选中时写「新对话」，选中后写它的名字', async () => {
    const wrapper = await render()
    expect(wrapper.find('.chat-panel__where').text()).toBe('新对话')

    await wrapper.find('button[title="锅炉那几台"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('.chat-panel__where').text()).toBe('锅炉那几台')
  })

  it('回合跑着时标出「回答中」，答完就撤', async () => {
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

  it('答完一轮点顶栏「新对话」就回到空白草稿、不再接着旧会话', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(sessionOf('s9'))
    api.readSession.mockResolvedValue({ ...sessionOf('s9'), messages: [] })
    const wrapper = await render()
    const newChat = () =>
      wrapper.findAll('button').find((one) => one.text() === '新对话')

    await wrapper.find('textarea').setValue('上限多少')
    await wrapper.find('button[aria-label="发送"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('上限 65 ℃')

    await newChat()?.trigger('click')
    await flushPromises()

    expect(wrapper.text()).not.toContain('上限 65 ℃')
    expect(wrapper.text()).toContain('可检索知识库资料或查询实时数据')
    // 下一句开一个新会话，而不是带着 s9 的上下文接着问
    api.createSession.mockResolvedValue(sessionOf('s10'))
    await wrapper.find('textarea').setValue('再问一句')
    await wrapper.find('button[aria-label="发送"]').trigger('click')
    await flushPromises()
    expect(api.createSession).toHaveBeenCalledTimes(2)
  })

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
})

describe('语音输入', () => {
  it('接了语音识别才有麦克风键', async () => {
    knowledgeApi.readCapability.mockResolvedValue(capabilityOf(true))
    const wrapper = await render()

    expect(wrapper.find('button[aria-label="开始语音输入"]').exists()).toBe(
      true,
    )
  })

  it('没接就没有那枚键', async () => {
    const wrapper = await render()

    expect(wrapper.find('button[aria-label="开始语音输入"]').exists()).toBe(
      false,
    )
  })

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

  it('能力接口返回的实时卡片上限会传给对话面板并按上限激活最新卡片', async () => {
    knowledgeApi.readCapability.mockResolvedValue({
      ...capabilityOf(false),
      chatMaxActiveLiveCards: 2,
    })
    const wrapper = await render()
    const panel = wrapper.getComponent(ChatPanel)
    expect(panel.props('liveCardLimit')).toBe(2)
  })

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

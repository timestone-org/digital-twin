/**
 * @fileoverview 知识库对话页面对检索范围的初始化、回写、恢复、暂存与冲突处理测试。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import {
  KNOWLEDGE_CHAT_CONFLICT_CODE,
  type KnowledgeChatSession,
} from '@dt/contracts'

import { BizError } from '@/api/client'
import type { KnowledgeBase, KnowledgeCapability } from '@/api/knowledge'
import KnowledgeChatPage from '@/pages/KnowledgeChat/index.vue'
import { useAuthStore } from '@/stores/auth'

const api = vi.hoisted(() => ({
  listSessions: vi.fn(),
  createSession: vi.fn(),
  readSession: vi.fn(),
  renameSession: vi.fn(),
  archiveSession: vi.fn(),
  deleteSession: vi.fn(),
  setSessionScope: vi.fn(),
  advanceTurn: vi.fn(),
}))

vi.mock('@/api/knowledgeChat', () => api)

const knowledgeApi = vi.hoisted(() => ({
  readCapability: vi.fn(),
  listBases: vi.fn(),
}))

vi.mock('@/api/knowledge', () => knowledgeApi)

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/knowledge/chat', query: {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

/**
 * 构造示例知识库对象。
 * @param id 知识库标识
 * @param name 知识库名称
 */
function baseOf(id: string, name: string): KnowledgeBase {
  return {
    id,
    name,
    description: '',
    strategy: 'hybrid',
    embeddingModel: null,
    dimensions: null,
    documentCount: 0,
    createdAt: '',
  }
}

/** 构造示例知识库能力响应。 */
function capability(): KnowledgeCapability {
  return {
    isEmbeddingEnabled: true,
    isModelEnabled: true,
    isAsrEnabled: false,
    sourceKinds: [],
    strategies: ['hybrid'],
    readyStrategies: ['hybrid'],
    acceptedSuffixes: ['.md'],
    index: { vector: 'pgvector', keyword: 'trgm', reason: '' },
    rerank: { isEnabled: false, model: '', reason: '这套部署没接重排' },
  }
}

/**
 * 构造示例对话会话对象。
 * @param id 会话标识
 * @param scope 会话检索范围
 * @param rowVersion 行版本号
 */
function sessionOf(
  id: string,
  scope: KnowledgeChatSession['base_scope'],
  rowVersion = 1,
): KnowledgeChatSession {
  return {
    id,
    user_id: 'u1',
    title: id,
    base_scope: scope,
    is_archived: false,
    row_version: rowVersion,
    last_error: null,
    created_at: '2026-09-03T00:00:00.000Z',
    updated_at: '2026-09-03T00:00:00.000Z',
  }
}

/** 设置当前测试会话为已登录状态。 */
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
  api.listSessions.mockResolvedValue([sessionOf('s1', null)])
  api.readSession.mockResolvedValue({ ...sessionOf('s1', null), messages: [] })
  knowledgeApi.readCapability.mockResolvedValue(capability())
  knowledgeApi.listBases.mockResolvedValue([
    baseOf('b1', '手册库'),
    baseOf('b2', '规程库'),
  ])
})

enableAutoUnmount(afterEach)

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/** 挂载知识库对话页面并等待异步初始化完成。 */
async function render() {
  signIn()
  const wrapper = mount(KnowledgeChatPage, { attachTo: document.body })
  await flushPromises()
  return wrapper
}

/** 获取范围选择器触发按钮。 */
function trigger(): HTMLButtonElement {
  const found = document.querySelector('button.chat-scope__trigger')
  if (!(found instanceof HTMLButtonElement)) throw new Error('没有范围选择器')
  return found
}

/**
 * 展开范围选择器并点击指定标签对应的复选框。
 * @param label 知识库标签文本
 */
async function pick(label: string): Promise<void> {
  trigger().click()
  await flushPromises()
  const box = [...document.querySelectorAll('label')]
    .find((node) => node.textContent?.includes(label))
    ?.querySelector('input[type="checkbox"]')
  if (!(box instanceof HTMLInputElement)) throw new Error(`没有「${label}」`)
  box.click()
  await flushPromises()
}

/**
 * 在会话列表中选择指定标识的会话。
 * @param id 会话标识
 */
async function selectSession(id: string): Promise<void> {
  const found = [...document.querySelectorAll('button')].find(
    (node) => node.getAttribute('title') === id,
  )
  found?.click()
  await flushPromises()
}

/** 页面级检索范围联动相关测试。 */
describe('范围选择器', () => {
  /** 验证新对话默认使用全部知识库范围。 */
  it('新对话默认全部知识库', async () => {
    await render()

    expect(trigger().textContent).toContain('全部知识库')
  })

  /** 验证修改范围时携带当前行版本写回会话。 */
  it('改了就写回这条会话，带上手上那份的行版本', async () => {
    api.setSessionScope.mockResolvedValue(
      sessionOf(
        's1',
        [{ base_id: 'b2', name: '规程库', is_missing: false }],
        2,
      ),
    )
    await render()
    await selectSession('s1')

    await pick('手册库')

    expect(api.setSessionScope).toHaveBeenCalledWith('s1', ['b2'], 1)
    expect(trigger().textContent).toContain('规程库')
  })

  /** 验证切换会话时范围选择器同步恢复对应会话的范围。 */
  it('切到另一条对话，选择器跟着恢复那一条的范围', async () => {
    api.listSessions.mockResolvedValue([
      sessionOf('s1', null),
      sessionOf('s2', [{ base_id: 'b1', name: '手册库', is_missing: false }]),
    ])
    await render()

    await selectSession('s2')

    expect(trigger().textContent).toContain('手册库')
  })

  /** 验证未创建会话前暂存所选范围并在首次创建会话时一并提交。 */
  it('⚠ 还没有对话时先攒着，建会话那一刻带上去，不空打一次接口', async () => {
    api.listSessions.mockResolvedValue([])
    api.createSession.mockResolvedValue(
      sessionOf('s9', [{ base_id: 'b2', name: '规程库', is_missing: false }]),
    )
    const wrapper = await render()

    await pick('手册库')
    expect(api.setSessionScope).not.toHaveBeenCalled()

    await wrapper.get('button.chat-scope__trigger').trigger('click')
    const create = wrapper
      .findAll('button')
      .find((one) => one.text().includes('新对话'))
    await create?.trigger('click')
    await flushPromises()
    expect(api.createSession).not.toHaveBeenCalled()
    api.advanceTurn.mockImplementation(async function* () {
      await Promise.resolve()
      yield 'event: turn.done\ndata: {"reply":"好"}\n\n'
    })
    await wrapper.get('textarea').setValue('查看手册')
    await wrapper.get('button[aria-label="发送"]').trigger('click')
    await flushPromises()

    expect(api.createSession).toHaveBeenCalledWith('', ['b2'])
  })

  /** 验证更新范围发生版本冲突时提示错误并重新拉取会话列表。 */
  it('⚠ 别处刚改过时说清并重新载入，而不是默默盖掉他划的范围', async () => {
    api.setSessionScope.mockRejectedValue(
      new BizError(
        KNOWLEDGE_CHAT_CONFLICT_CODE,
        '其他会话已更新检索范围',
        409,
        't',
      ),
    )
    const wrapper = await render()
    await selectSession('s1')

    await pick('手册库')

    expect(wrapper.text()).toContain('其他会话已更新检索范围')
    expect(api.listSessions).toHaveBeenCalledTimes(2)
  })

  /** 验证存在 22 个知识库时从全部范围勾选首个库仅提交单库范围避免超限。 */
  it('存在 22 个知识库时从全部收窄仅提交选中的单个知识库', async () => {
    const bases22 = Array.from({ length: 22 }, (_, index) =>
      baseOf(`b${index}`, `库${index}`),
    )
    knowledgeApi.listBases.mockResolvedValue(bases22)
    api.setSessionScope.mockResolvedValue(
      sessionOf('s1', [{ base_id: 'b0', name: '库0', is_missing: false }], 2),
    )
    await render()
    await selectSession('s1')

    await pick('库0')

    expect(api.setSessionScope).toHaveBeenCalledWith('s1', ['b0'], 1)
  })
})

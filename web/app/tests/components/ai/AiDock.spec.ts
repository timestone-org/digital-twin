/**
 * @fileoverview 契约：入口只在「有权限 + 这套部署有助手」时出现；
 * 在 AppShell 内挂载时收进顶栏右上角，支持点击切换开合与 ⌘I 快捷键。
 */
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, h, ref } from 'vue'
import {
  PERMISSION_CODES,
  type AssistantContextUsage,
  type AssistantPlan,
} from '@dt/contracts'

import AiAssistantPanel from '@/components/ai/AiAssistantPanel.vue'
import AiCoreIcon from '@/components/ai/AiCoreIcon.vue'
import AiDock from '@/components/ai/AiDock.vue'
import AppShell from '@/components/layout/AppShell.vue'
import type { AiConversation, ChatEntry } from '@/composables/useAiConversation'
import { newComposeState, type AiPanel } from '@/composables/useAiPanel'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/', query: {} }),
  RouterLink: {
    props: ['to'],
    template: '<a :href="to"><slot /></a>',
  },
}))

function fakeChat(): AiConversation {
  return {
    entries: computed<readonly ChatEntry[]>(() => []),
    isRunning: ref(false),
    isAsking: ref(false),
    plan: ref<AssistantPlan | null>(null),
    contextUsage: ref<AssistantContextUsage | null>(null),
    send: vi.fn(() => Promise.resolve()),
    stop: vi.fn(),
    clear: vi.fn(),
    restore: vi.fn(),
    answerAsk: vi.fn(),
    note: vi.fn(),
  }
}

function fakeAi(open = false, available = true): AiPanel {
  const isOpen = ref<boolean>(open)
  return {
    isAvailable: ref<boolean>(available),
    models: ref([]),
    attachmentSuffixes: ref([]),
    choice: ref({ profile: '', effort: '' }),
    pickModel: vi.fn(() => Promise.resolve()),
    isPickingModel: ref(false),
    isModelUnconfirmed: ref(false),
    verifyModel: vi.fn(() => Promise.resolve()),
    isOpen,
    sessionId: ref<string | null>(null),
    chat: fakeChat(),
    compose: newComposeState(),
    open: vi.fn(() => {
      isOpen.value = true
      return Promise.resolve()
    }),
    close: vi.fn(() => {
      isOpen.value = false
    }),
  }
}

function mountDock(ai: AiPanel) {
  return mount(AiDock, {
    props: {
      ai,
      surfaceLabel: '大屏编辑器',
      hint: '助手改的是草稿，保存要你自己按。',
    },
  })
}

function grant(codes: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    username: 'admin',
    full_name: '管理员',
    role: { name: 'admin' },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  } as never
  auth.accessToken = 'token'
}

beforeEach(() => {
  setActivePinia(createPinia())
  grant([PERMISSION_CODES.assistantUse])
})

describe('AiDock', () => {
  it('在 AppShell 内挂载时，入口自动收进顶栏右上角并可点击切换面板开合', async () => {
    const ai = fakeAi()
    const wrapper = mount(AppShell, {
      props: { title: '大屏编辑器' },
      slots: {
        default: () =>
          h(AiDock, {
            ai,
            surfaceLabel: '大屏编辑器',
            hint: '助手改的是草稿，保存要你自己按。',
          }),
      },
    })
    await wrapper.vm.$nextTick()

    const header = wrapper.get('header')
    const trigger = header.get('button[aria-label="打开 AI 助手"]')
    expect(trigger.classes()).toContain('is-topbar')
    expect(trigger.classes()).not.toContain('has-caption')
    expect(trigger.attributes('aria-expanded')).toBe('false')
    expect(trigger.attributes('title')).toContain('AI 助手')
    expect(trigger.text()).toBe('')
    expect(trigger.find('.ai-dock__title').exists()).toBe(false)
    expect(trigger.find('svg.ai-core').exists()).toBe(true)

    await trigger.trigger('click')
    expect(ai.open).toHaveBeenCalledTimes(1)
    await wrapper.vm.$nextTick()

    const opened = header.get('button[aria-label="收起 AI 助手"]')
    expect(opened.attributes('aria-expanded')).toBe('true')
    expect(opened.text()).toBe('')
    expect(wrapper.findComponent(AiAssistantPanel).exists()).toBe(true)

    await opened.trigger('click')
    expect(ai.close).toHaveBeenCalledTimes(1)
    await wrapper.vm.$nextTick()
    expect(wrapper.findComponent(AiAssistantPanel).exists()).toBe(false)
    wrapper.unmount()
  })

  it('模型切换状态透传给输入面板，关闭后入口仍展示确认状态', async () => {
    const ai = fakeAi(true)
    ai.isPickingModel.value = true
    const wrapper = mountDock(ai)
    expect(
      wrapper.getComponent(AiAssistantPanel).props('modelSelection'),
    ).toEqual({ isPicking: true, isUnconfirmed: false })
    wrapper.getComponent(AiAssistantPanel).vm.$emit('verify-model')
    await wrapper.vm.$nextTick()
    expect(ai.verifyModel).toHaveBeenCalledTimes(1)
    ai.isOpen.value = false
    await wrapper.vm.$nextTick()
    expect(wrapper.get('.ai-dock__call').classes()).toContain('is-busy')
    expect(wrapper.get('.ai-dock__call').classes()).toContain('has-caption')
    expect(wrapper.text()).toContain('确认模型…')
    wrapper.unmount()
  })

  it('脱离 AppShell 单独挂载时以独立右上角入口呈现', () => {
    const wrapper = mountDock(fakeAi())
    const call = wrapper.get('button[aria-label="打开 AI 助手"]')
    expect(call.classes()).toContain('is-standalone')
    expect(call.classes()).not.toContain('has-caption')
    expect(call.text()).toBe('')
    expect(wrapper.findComponent(AiCoreIcon).exists()).toBe(true)
    wrapper.unmount()
  })

  it('点击入口打开面板，再次点击收起', async () => {
    const ai = fakeAi()
    const wrapper = mountDock(ai)
    await wrapper.get('button[aria-label="打开 AI 助手"]').trigger('click')
    expect(ai.open).toHaveBeenCalledTimes(1)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('aside').exists()).toBe(true)

    await wrapper.get('button[aria-label="收起 AI 助手"]').trigger('click')
    expect(ai.close).toHaveBeenCalledTimes(1)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('aside').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each([
    ['还在执行', 'isRunning', '处理中…', 'thinking'],
    ['等待回答', 'isAsking', '等待选择', 'asking'],
  ] as const)(
    '助手%s时在入口展示实时状态与对应表情',
    (_, state, caption, mood) => {
      const ai = fakeAi()
      ai.chat[state].value = true
      const wrapper = mountDock(ai)

      expect(wrapper.get('.ai-dock__call').classes()).toContain('has-caption')
      expect(wrapper.text()).toContain(caption)
      expect(wrapper.getComponent(AiCoreIcon).props('mood')).toBe(mood)
      wrapper.unmount()
    },
  )

  it('这套部署没有助手时干净地不出现', () => {
    const wrapper = mountDock(fakeAi(false, false))
    expect(wrapper.find('button').exists()).toBe(false)
    wrapper.unmount()
  })

  it('没权限时不出现，而不是出现一个点了报错的按钮', () => {
    grant([])
    const wrapper = mountDock(fakeAi())
    expect(wrapper.find('button').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('⌘I 开合', () => {
  function press(init: KeyboardEventInit): void {
    window.dispatchEvent(new KeyboardEvent('keydown', init))
  }

  it('关着时 ⌘I 打开', () => {
    const ai = fakeAi()
    const wrapper = mountDock(ai)
    press({ key: 'i', metaKey: true })
    expect(ai.open).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('开着时 Ctrl+I 收起', () => {
    const ai = fakeAi(true)
    const wrapper = mountDock(ai)
    press({ key: 'i', ctrlKey: true })
    expect(ai.close).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('这套部署没有助手时 ⌘I 什么都不做', () => {
    const ai = fakeAi(false, false)
    const wrapper = mountDock(ai)
    press({ key: 'i', metaKey: true })
    expect(ai.open).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('卸载后不再吞别的页面的 ⌘I', () => {
    const ai = fakeAi()
    const wrapper = mountDock(ai)
    wrapper.unmount()
    press({ key: 'i', metaKey: true })
    expect(ai.open).not.toHaveBeenCalled()
  })
})

/** @fileoverview 验证孪生编辑器浮层仅转发交互事件并按服务可用性与权限控制助手入口。 */
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { computed, nextTick, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PERMISSION_CODES,
  type AssistantPlan,
  type AssistantContextUsage,
} from '@dt/contracts'

import BulkPartsDialog from '@/pages/TwinEditor/components/BulkPartsDialog.vue'
import TwinOverlays from '@/pages/TwinEditor/components/TwinOverlays.vue'
import type { AiConversation, ChatEntry } from '@/composables/useAiConversation'
import { newComposeState, type AiPanel } from '@/composables/useAiPanel'
import type { BulkParts } from '@/pages/TwinEditor/scripts/useBulkParts'
import type { TwinBindings } from '@/pages/TwinEditor/scripts/useTwinBindings'
import { useAuthStore } from '@/stores/auth'

/** 构造批量添加部件的测试状态。 */
function bulk(): BulkParts {
  return {
    open: ref(true),
    candidates: computed(() => []),
    openBlank: vi.fn(),
  }
}

/** 构造绑定面板的测试状态。 */
function binding(): TwinBindings {
  return {
    bindings: computed(() => []),
    write: vi.fn(),
    writeMany: vi.fn(),
    bind: vi.fn(),
    drop: vi.fn(),
    removeRow: vi.fn(),
    pickingFieldKey: ref<string | null>(null),
    pickingLabel: computed(() => null),
    pickPoint: vi.fn(),
    closePicker: vi.fn(),
    liveValues: computed(() => undefined),
    datasetWarning: computed(() => ''),
    readBinding: () => () => ({ state: 'pending' }),
    readSample: () => undefined,
  }
}

/** 构造 AI 会话的测试状态。 */
function chat(): AiConversation {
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

/**
 * 构造 AI 助手面板的测试状态。
 * @param isAvailable 助手服务是否可用
 */
function panel(isAvailable: boolean): AiPanel {
  return {
    isAvailable: ref(isAvailable),
    models: ref([]),
    attachmentSuffixes: ref([]),
    choice: ref({ profile: '', effort: '' }),
    pickModel: vi.fn(() => Promise.resolve()),
    isPickingModel: ref(false),
    isModelUnconfirmed: ref(false),
    verifyModel: vi.fn(() => Promise.resolve()),
    isOpen: ref(false),
    sessionId: ref<string | null>(null),
    chat: chat(),
    compose: newComposeState(),
    open: vi.fn(() => Promise.resolve()),
    close: vi.fn(),
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  grant([PERMISSION_CODES.assistantUse])
})

/**
 * 授予当前测试用户指定权限码列表。
 * @param codes 授权的权限码列表
 */
function grant(codes: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    username: 'u',
    role: { name: 'r' },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  } as never
  auth.accessToken = 'token'
}

/**
 * 挂载孪生浮层组件。
 * @param isAvailable 助手服务是否可用
 */
function setup(isAvailable = false) {
  return mount(TwinOverlays, {
    props: { bulk: bulk(), binding: binding(), ai: panel(isAvailable) },
    global: { stubs: { teleport: true } },
  })
}

/** 验证批量添加部件浮层的开关与确认事件上抛契约。 */
describe('批量加部件', () => {
  /** 验证关闭弹窗时向上发出开关更新事件。 */
  it('关弹窗是上抛，不是就地改 prop', async () => {
    const wrapper = setup()
    const dialog = wrapper.getComponent(BulkPartsDialog)
    dialog.vm.$emit('update:open', false)
    await nextTick()
    expect(wrapper.emitted('update:bulk-open')).toEqual([[false]])
    wrapper.unmount()
  })

  /** 验证确认添加部件时向上转发所选部件名。 */
  it('确认选中的部件名一路上抛给页面', async () => {
    const wrapper = setup()
    const dialog = wrapper.getComponent(BulkPartsDialog)
    dialog.vm.$emit('confirm', ['泵体', '阀门'])
    await nextTick()
    expect(wrapper.emitted('add-parts')).toEqual([[['泵体', '阀门']]])
    wrapper.unmount()
  })
})

const CALL = '[aria-label="打开 AI 助手"]' // 助手入口按钮选择器

/** 验证 AI 助手入口在服务可用性与权限条件下的显隐契约。 */
describe('助手浮层', () => {
  /** 验证助手服务不可用时隐藏入口按钮。 */
  it('这套部署没有助手时入口不出现', () => {
    const wrapper = setup(false)
    expect(wrapper.find(CALL).exists()).toBe(false)
    wrapper.unmount()
  })

  /** 验证服务可用且具备权限时展示入口按钮。 */
  it('探到了就把入口亮出来', () => {
    const wrapper = setup(true)
    expect(wrapper.find(CALL).exists()).toBe(true)
    wrapper.unmount()
  })

  /** 验证缺少使用权限时即使服务可用也隐藏入口按钮。 */
  it('没有 assistant:use 时，即使服务在也不出现', () => {
    grant([])
    const wrapper = setup(true)
    expect(wrapper.find(CALL).exists()).toBe(false)
    wrapper.unmount()
  })
})

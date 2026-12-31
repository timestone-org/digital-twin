/**
 * @fileoverview 订阅账号面板契约：挂载刷新、已连接信息与告警、设备码登录/取消与确认退出。
 */
import { ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LlmCredential, LlmDeviceLoginStart } from '@dt/contracts'

import { DtButton, useToast } from '@dt/ui'
import type * as DtUi from '@dt/ui'
import DeviceCodeCard from '@/pages/System/Models/components/DeviceCodeCard.vue'
import type { CodexLogin } from '@/pages/System/Models/scripts/useCodexLogin'

const askMock = vi.fn<() => Promise<boolean>>()
let loginStub: CodexLogin

vi.mock('@dt/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof DtUi>()
  return {
    ...actual,
    useConfirm: () => ({ ask: askMock }),
  }
})

vi.mock('@/pages/System/Models/scripts/useCodexLogin', () => ({
  useCodexLogin: (_ref: () => string, onChanged?: () => void) => {
    void onChanged
    return loginStub
  },
}))

import CodexAccountPanel from '@/pages/System/Models/components/CodexAccountPanel.vue'

/**
 * 构造订阅登录状态测试桩对象。
 * @param overrides 需要覆盖的状态字段
 */
function makeLogin(
  overrides: {
    status?: LlmCredential | null
    pending?: LlmDeviceLoginStart | null
    error?: string
  } = {},
): CodexLogin {
  return {
    status: ref<LlmCredential | null>(overrides.status ?? null),
    pending: ref<LlmDeviceLoginStart | null>(overrides.pending ?? null),
    isBusy: ref(false),
    error: ref(overrides.error ?? ''),
    refresh: vi.fn().mockResolvedValue(undefined),
    begin: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn(),
    signOut: vi.fn().mockResolvedValue(undefined),
  }
}

afterEach(() => {
  askMock.mockReset()
  useToast().clear()
  vi.restoreAllMocks()
})

/** 测试订阅账号面板组件。 */
describe('CodexAccountPanel', () => {
  /** 验证面板展示错误、账号信息、续期警告与设备码卡片并支持发起与取消登录。 */
  it('展示错误、连接态账号信息、续期警告与设备码卡片并触发登录和取消', async () => {
    loginStub = makeLogin({
      error: '查询失败',
      status: {
        provider_id: 'codex',
        is_connected: true,
        account_label: 'a***@example.com',
        plan_label: 'Pro',
        expires_at: '2026-05-01T00:00:00Z',
        last_refresh_at: '2026-04-01T00:00:00Z',
        last_error: '网络抖动',
      },
      pending: {
        ref: 'ref-1',
        verification_uri: 'https://auth.example/device',
        user_code: 'ABCD-1234',
        expires_in_s: 300,
        interval_s: 5,
      },
    })

    const wrapper = mount(CodexAccountPanel, {
      props: { providerRef: 'codex' },
      global: { stubs: { DeviceCodeCard: true } },
    })
    await flushPromises()

    expect(loginStub.refresh).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('查询失败')
    expect(wrapper.text()).toContain('a***@example.com')
    expect(wrapper.text()).toContain('网络抖动')

    wrapper.getComponent(DeviceCodeCard).vm.$emit('cancel')
    expect(loginStub.cancel).toHaveBeenCalledTimes(1)

    loginStub.pending.value = null
    await flushPromises()
    const switchBtn = wrapper
      .findAll('button')
      .find((b) => b.text().trim() === '切换账号')
    await switchBtn?.trigger('click')
    expect(loginStub.begin).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 验证退出登录按钮语义、确认流程及成功提示。 */
  it('退出登录需先确认：取消不登出，确认后登出并提示成功', async () => {
    loginStub = makeLogin({
      status: {
        provider_id: 'p-codex',
        is_connected: true,
        account_label: null,
        plan_label: null,
        expires_at: null,
        last_refresh_at: null,
        last_error: null,
      },
    })
    askMock.mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    const wrapper = mount(CodexAccountPanel, {
      props: { providerRef: 'p-codex' },
    })
    await flushPromises()

    const outComp = wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '退出登录')
    expect(outComp?.props('intent')).toBe('neutral')

    await outComp?.trigger('click')
    await flushPromises()
    expect(loginStub.signOut).not.toHaveBeenCalled()

    await outComp?.trigger('click')
    await flushPromises()
    expect(loginStub.signOut).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('changed')).toHaveLength(1)
    expect(
      useToast().toasts.value.some(
        (one) => one.intent === 'success' && one.message === '已退出订阅账号',
      ),
    ).toBe(true)
    wrapper.unmount()
  })

  /** 验证退出登录失败时不弹出成功提示。 */
  it('退出登录失败时不弹出已退出成功提示', async () => {
    loginStub = makeLogin({
      status: {
        provider_id: 'p-codex',
        is_connected: true,
        account_label: null,
        plan_label: null,
        expires_at: null,
        last_refresh_at: null,
        last_error: null,
      },
    })
    vi.mocked(loginStub.signOut).mockImplementation(() => {
      loginStub.error.value = '网络异常'
      return Promise.resolve()
    })
    askMock.mockResolvedValueOnce(true)

    const wrapper = mount(CodexAccountPanel, {
      props: { providerRef: 'p-codex' },
    })
    await flushPromises()

    const outBtn = wrapper
      .findAll('button')
      .find((b) => b.text().trim() === '退出登录')
    await outBtn?.trigger('click')
    await flushPromises()
    expect(
      useToast().toasts.value.some((one) => one.message === '已退出订阅账号'),
    ).toBe(false)
    wrapper.unmount()
  })
})

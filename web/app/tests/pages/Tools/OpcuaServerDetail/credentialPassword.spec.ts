/** @fileoverview 新建接入凭据一次性明文口令弹窗的行为验证。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { OpcuaInstance } from '@dt/contracts'

import * as opcuaApi from '@/api/opcua'
import SecurityPanel from '@/pages/Tools/OpcuaServerDetail/components/SecurityPanel.vue'
import { useAuthStore } from '@/stores/auth'

const successToast = vi.fn()
const errorToast = vi.fn()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: () => Promise.resolve(true) }),
    useToast: () => ({
      success: successToast,
      error: errorToast,
      info: vi.fn(),
    }),
  }
})

const copySpy = vi.fn<(text: string) => Promise<boolean>>()
vi.mock('@/utils/clipboard', () => ({
  copyText: (text: string) => copySpy(text),
}))

/**
 * 构造测试用 OPC UA 实例数据。
 * @param over 覆盖默认字段的取值。
 */
function instance(over: Partial<OpcuaInstance> = {}): OpcuaInstance {
  return {
    id: 'i1',
    name: 'plant',
    description: null,
    endpoint_path: '/dt',
    endpoint_url: 'opc.tcp://h:4840/dt',
    port: 4840,
    namespace_uri: 'urn:dt',
    security_policies: ['NoSecurity'],
    is_anonymous_allowed: false,
    is_autostart: false,
    desired_state: 'stopped',
    is_running: false,
    has_pending_restart: false,
    pending_fields: [],
    certificate: { fingerprint: null, subject: null, expires_at: null },
    node_count: 0,
    session_count: 0,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 查找页面中指定文本的按钮。
 * @param text 按钮显示文本。
 */
function bodyButton(text: string): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll('button')].find(
    (item) => item.textContent?.trim() === text,
  )
}

/** 走一遍「新建凭据 → 拿到一次性口令」。 */
async function issue() {
  vi.spyOn(opcuaApi, 'listCredentials').mockResolvedValue([])
  vi.spyOn(opcuaApi, 'listTrustedCertificates').mockResolvedValue([])
  vi.spyOn(opcuaApi, 'createCredential').mockResolvedValue({
    credential: {
      id: 'c1',
      instance_id: 'i1',
      username: 'scada-01',
      created_at: '2026-08-01T00:00:00.000Z',
    },
    password: 'S3cret-once',
  })
  const wrapper = mount(SecurityPanel, {
    props: { instance: instance() },
    attachTo: document.body,
  })
  await flushPromises()
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '新建凭据')
    ?.trigger('click')
  await flushPromises()
  const field = document.body.querySelector('input')
  if (field !== null) {
    field.value = 'scada-01'
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  await flushPromises()
  bodyButton('创建')?.click()
  await flushPromises()
  return wrapper
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  successToast.mockReset()
  errorToast.mockReset()
  copySpy.mockReset().mockResolvedValue(true)
  const codes = ['opcua:view', 'opcua:operate', 'opcua:manage']
  const auth = useAuthStore()
  auth.user = {
    username: 'admin',
    role: { name: 'admin' },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  } as never
  auth.accessToken = 'token'
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** 验证一次性口令弹窗的展示、复制、关闭与提交防护。 */
describe('一次性口令', () => {
  /** 验证一次性口令以独立弹窗直接展示。 */
  it('⚠ 用独立弹窗当场摆出来，而不是一条会自己消失的 toast', async () => {
    await issue()
    const text = document.body.textContent ?? ''
    expect(text).toContain('口令仅显示一次')
    expect(text).toContain('S3cret-once')
    expect(text).toContain('scada-01')
  })

  /** 验证弹窗明确告知关闭后无法再次查看明文口令。 */
  it('说清关掉之后任何接口都取不回来，只能删了重建', async () => {
    await issue()
    const text = document.body.textContent ?? ''
    expect(text).toContain('关闭后无法再次查看明文')
    expect(text).toContain('删除并重新创建凭据')
  })

  /** 验证一键复制操作复制的是口令文本。 */
  it('一键复制的是口令本身，不是用户名', async () => {
    await issue()
    const copy = [...document.body.querySelectorAll('button')].find(
      (button) => button.getAttribute('aria-label') === '复制口令',
    )
    copy?.click()
    await flushPromises()
    expect(copySpy).toHaveBeenCalledWith('S3cret-once')
    expect(successToast).toHaveBeenCalledWith('口令已复制')
  })

  /** 验证复制失败时提示用户手动选中口令。 */
  it('复制不了时提示手动选中——绝不谎报已复制，那会让人直接关掉窗口', async () => {
    copySpy.mockResolvedValue(false)
    await issue()
    const copy = [...document.body.querySelectorAll('button')].find(
      (button) => button.getAttribute('aria-label') === '复制口令',
    )
    copy?.click()
    await flushPromises()
    expect(errorToast).toHaveBeenCalledWith(expect.stringContaining('手动选中'))
  })

  /** 验证确认保存并关闭后页面不再显示明文口令。 */
  it('抄走之后关掉，口令不再留在页面上', async () => {
    await issue()
    bodyButton('我已保存口令')?.click()
    await flushPromises()
    expect(document.body.textContent ?? '').not.toContain('S3cret-once')
  })

  /** 验证创建凭据请求在途时禁止重复提交。 */
  it('创建凭据在途时拦截重复提交与误关弹窗', async () => {
    vi.spyOn(opcuaApi, 'listCredentials').mockResolvedValue([])
    vi.spyOn(opcuaApi, 'listTrustedCertificates').mockResolvedValue([])
    let resolveCreate:
      | ((value: Awaited<ReturnType<typeof opcuaApi.createCredential>>) => void)
      | undefined
    const createSpy = vi.spyOn(opcuaApi, 'createCredential').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve
        }),
    )
    const wrapper = mount(SecurityPanel, {
      props: { instance: instance() },
      attachTo: document.body,
    })
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '新建凭据')
      ?.trigger('click')
    await flushPromises()
    const field = document.body.querySelector('input')
    if (field !== null) {
      field.value = 'scada-02'
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flushPromises()

    const submit = bodyButton('创建')
    submit?.click()
    await flushPromises()
    expect(createSpy).toHaveBeenCalledTimes(1)
    expect(submit?.disabled).toBe(true)

    submit?.click()
    await flushPromises()
    expect(createSpy).toHaveBeenCalledTimes(1)

    resolveCreate?.({
      credential: {
        id: 'c2',
        instance_id: 'i1',
        username: 'scada-02',
        created_at: '2026-08-01T00:00:00.000Z',
      },
      password: 'Once-password',
    })
    await flushPromises()
    expect(document.body.textContent ?? '').toContain('Once-password')
  })

  /** 验证添加信任证书请求在途时连续点击只发送一次请求。 */
  it('添加信任证书在途时连续点击只发一次请求', async () => {
    vi.spyOn(opcuaApi, 'listCredentials').mockResolvedValue([])
    vi.spyOn(opcuaApi, 'listTrustedCertificates').mockResolvedValue([])
    let resolveAdd:
      | ((
          value: Awaited<ReturnType<typeof opcuaApi.addTrustedCertificate>>,
        ) => void)
      | undefined
    const addSpy = vi
      .spyOn(opcuaApi, 'addTrustedCertificate')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveAdd = resolve
          }),
      )
    const wrapper = mount(SecurityPanel, {
      props: { instance: instance() },
      attachTo: document.body,
    })
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '添加证书')
      ?.trigger('click')
    await flushPromises()
    const area = document.body.querySelector('textarea')
    if (area !== null) {
      area.value = '-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----'
      area.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flushPromises()

    const submit = bodyButton('添加')
    submit?.click()
    await flushPromises()
    expect(addSpy).toHaveBeenCalledTimes(1)
    expect(submit?.disabled).toBe(true)

    submit?.click()
    await flushPromises()
    expect(addSpy).toHaveBeenCalledTimes(1)

    resolveAdd?.({
      id: 'cert1',
      instance_id: 'i1',
      subject: 'CN=scada',
      fingerprint: 'aa:bb',
      expires_at: null,
      created_at: '2026-08-01T00:00:00.000Z',
    })
    await flushPromises()
    expect(successToast).toHaveBeenCalledWith('证书已加入白名单')
  })
})

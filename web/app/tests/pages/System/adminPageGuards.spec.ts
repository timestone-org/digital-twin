/** @fileoverview 用户管理页与 API 密钥管理页的角色加载错误反馈及操作忙碌防重锁测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { ApiKey, AuthUser, UserListItem } from '@dt/contracts'
import { useConfirm, useToast } from '@dt/ui'

import * as admin from '@/api/admin'
import * as apiKeys from '@/api/apiKeys'
import * as authApi from '@/api/auth'
import { BizError, TransportError } from '@/api/client'
import { __resetPermissionCatalog } from '@/features/permissions/usePermissionCatalog'
import ApiKeysPage from '@/pages/System/ApiKeys/index.vue'
import UsersPage from '@/pages/System/Users/index.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/system/users', query: {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

/**
 * 构造用户列表项测试数据。
 * @param over 需要覆盖的用户字段
 */
function userRow(over: Partial<UserListItem> = {}): UserListItem {
  return {
    id: 'u1',
    username: 'alice',
    email: 'alice@example.com',
    full_name: '爱丽丝',
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    role: { id: 'r1', name: 'viewer', description: null, is_builtin: true },
    direct_permission_count: 0,
    ...over,
  }
}

/**
 * 构造包含权限集合的用户详情测试数据。
 * @param over 需要覆盖的用户详情字段
 */
function authUser(over: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 'me',
    username: 'admin',
    email: 'admin@example.com',
    full_name: '管理员',
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    role: { id: 'r-admin', name: 'admin', description: null, is_builtin: true },
    role_permissions: ['user:view'],
    direct_permissions: [],
    permissions: ['user:view'],
    ...over,
  }
}

/**
 * 构造 API 密钥测试数据。
 * @param over 需要覆盖的密钥字段
 */
function apiKeyRow(over: Partial<ApiKey> = {}): ApiKey {
  return {
    id: 'k1',
    user_id: 'u1',
    name: '第三方同步密钥',
    prefix: 'a1b2c3d4',
    is_active: true,
    expires_at: null,
    last_used_at: null,
    revoked_at: null,
    created_at: '2026-08-14T00:00:00.000Z',
    ...over,
  }
}

/**
 * 写入指定权限码的登录会话状态。
 * @param codes 账号持有的权限码列表
 */
function signIn(codes: string[]): void {
  const auth = useAuthStore()
  auth.user = authUser({ role_permissions: codes, permissions: codes })
  auth.accessToken = 'token'
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  __resetPermissionCatalog()
  vi.spyOn(authApi, 'fetchPermissionCatalog').mockResolvedValue({
    items: [],
    groups: [],
  })
})

afterEach(() => {
  useToast().clear()
  useConfirm().resolve(false)
  vi.restoreAllMocks()
})

/** 用户管理页角色加载失败提示与写操作忙碌防重锁测试。 */
describe('Users 页面错误提示与忙碌防重锁', () => {
  /** 验证角色列表加载失败时弹出明确错误通知且不影响用户列表展示。 */
  it('角色列表加载失败时弹出错误提示，不静默置空角色下拉', async () => {
    vi.spyOn(admin, 'listUsers').mockResolvedValue({
      items: [userRow()],
      page: 1,
      size: 20,
      total: 1,
    })
    vi.spyOn(admin, 'listRoles').mockRejectedValue(
      new TransportError(0, '角色服务连接超时'),
    )
    signIn(['user:view'])
    const wrapper = mount(UsersPage)
    await flushPromises()

    expect(wrapper.text()).toContain('alice')
    expect(
      useToast().toasts.value.some(
        (toast) =>
          toast.intent === 'danger' &&
          toast.message.includes('角色列表加载失败') &&
          toast.message.includes('角色服务连接超时'),
      ),
    ).toBe(true)
  })

  /** 验证启停用户请求在途期间拦截重复触发，完成后释放忙碌锁。 */
  it('启停账号请求在途期间忽略重复点击，完成后恢复操作', async () => {
    vi.spyOn(admin, 'listUsers').mockResolvedValue({
      items: [userRow({ id: 'u1', is_active: true })],
      page: 1,
      size: 20,
      total: 1,
    })
    vi.spyOn(admin, 'listRoles').mockResolvedValue({
      items: [],
      page: 1,
      size: 200,
      total: 0,
    })
    const gate: { release: (() => void) | null } = { release: null }
    const setActive = vi.spyOn(admin, 'setUserActive').mockImplementation(
      () =>
        new Promise<AuthUser>((resolve) => {
          gate.release = () => resolve(authUser({ id: 'u1', is_active: false }))
        }),
    )
    signIn(['user:view', 'user:manage', 'user:delete'])
    const wrapper = mount(UsersPage)
    await flushPromises()

    await wrapper.find('[aria-label="停用"]').trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(setActive).toHaveBeenCalledTimes(1)

    await wrapper.find('[aria-label="停用"]').trigger('click')
    await wrapper.find('[aria-label="删除"]').trigger('click')
    await flushPromises()
    expect(useConfirm().pending.value).toBeNull()
    expect(setActive).toHaveBeenCalledTimes(1)

    gate.release?.()
    await flushPromises()

    await wrapper.find('[aria-label="停用"]').trigger('click')
    await flushPromises()
    expect(useConfirm().pending.value).not.toBeNull()
  })

  /** 验证确认删除用户后请求在途期间拦截重复触发，失败后释放忙碌锁。 */
  it('删除用户请求在途期间拦截重复触发，失败后释放锁并提示错误', async () => {
    vi.spyOn(admin, 'listUsers').mockResolvedValue({
      items: [userRow({ id: 'u1', is_active: false })],
      page: 1,
      size: 20,
      total: 1,
    })
    vi.spyOn(admin, 'listRoles').mockResolvedValue({
      items: [],
      page: 1,
      size: 200,
      total: 0,
    })
    const gate: { reject: ((reason: Error) => void) | null } = { reject: null }
    const remove = vi.spyOn(admin, 'deleteUser').mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          gate.reject = reject
        }),
    )
    const setActive = vi.spyOn(admin, 'setUserActive')
    signIn(['user:view', 'user:manage', 'user:delete'])
    const wrapper = mount(UsersPage)
    await flushPromises()

    await wrapper.find('[aria-label="删除"]').trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(remove).toHaveBeenCalledTimes(1)

    await wrapper.find('[aria-label="删除"]').trigger('click')
    await wrapper.find('[aria-label="启用"]').trigger('click')
    await flushPromises()
    expect(useConfirm().pending.value).toBeNull()
    expect(remove).toHaveBeenCalledTimes(1)
    expect(setActive).not.toHaveBeenCalled()

    gate.reject?.(new BizError(40108, '无法删除该账号', 403, 't'))
    await flushPromises()
    expect(
      useToast().toasts.value.some(
        (toast) =>
          toast.intent === 'danger' && toast.message.includes('无法删除该账号'),
      ),
    ).toBe(true)

    await wrapper.find('[aria-label="删除"]').trigger('click')
    await flushPromises()
    expect(useConfirm().pending.value).not.toBeNull()
  })
})

/** API 密钥管理页吊销操作忙碌防重锁测试。 */
describe('ApiKeys 页面吊销忙碌防重锁', () => {
  /** 验证确认吊销密钥后请求在途期间拦截重复触发，完成后释放忙碌锁。 */
  it('吊销密钥请求在途期间拦截重复点击，完成后恢复操作', async () => {
    vi.spyOn(admin, 'getUser').mockResolvedValue(authUser({ id: 'u1' }))
    vi.spyOn(apiKeys, 'listApiKeys').mockResolvedValue({
      items: [apiKeyRow()],
      page: 1,
      size: 20,
      total: 1,
    })
    const gate: { release: (() => void) | null } = { release: null }
    const revoke = vi.spyOn(apiKeys, 'revokeApiKey').mockImplementation(
      () =>
        new Promise<ApiKey>((resolve) => {
          gate.release = () =>
            resolve(
              apiKeyRow({
                revoked_at: '2026-08-14T01:00:00.000Z',
                is_active: false,
              }),
            )
        }),
    )
    signIn(['user:view', 'user:manage'])
    const wrapper = mount(ApiKeysPage)
    await flushPromises()

    await wrapper.find('[aria-label="吊销"]').trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(revoke).toHaveBeenCalledTimes(1)

    await wrapper.find('[aria-label="吊销"]').trigger('click')
    await flushPromises()
    expect(useConfirm().pending.value).toBeNull()
    expect(revoke).toHaveBeenCalledTimes(1)

    gate.release?.()
    await flushPromises()

    await wrapper.find('[aria-label="吊销"]').trigger('click')
    await flushPromises()
    expect(useConfirm().pending.value).not.toBeNull()
  })
})

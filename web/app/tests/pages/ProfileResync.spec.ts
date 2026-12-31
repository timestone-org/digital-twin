/** @fileoverview 个人资料表单的回填、草稿保留、密码校验与错误提示验证。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

import { ERROR_CODES } from '@dt/contracts'
import * as authApi from '@/api/auth'
import { BizError } from '@/api/client'
import { STORAGE_KEYS } from '@/features/auth/tokenStore'
import { __resetPermissionCatalog } from '@/features/permissions/usePermissionCatalog'
import ProfilePage from '@/pages/Profile/index.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/', query: {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

/**
 * 构造指定邮箱的测试用户资料。
 * @param email 用户邮箱地址。
 * @param over 需要覆盖的用户字段。
 */
function user(email: string, over: Record<string, unknown> = {}) {
  return {
    username: 'alice',
    full_name: '爱丽丝',
    email,
    phone: '',
    is_active: true,
    role: { name: 'viewer' },
    role_permissions: [],
    direct_permissions: [],
    permissions: [],
    ...over,
  } as never
}

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  const auth = useAuthStore()
  auth.user = user('old@x.com')
  auth.accessToken = 'token'
})

afterEach(() => {
  __resetPermissionCatalog()
  vi.restoreAllMocks()
})

/** 验证页面使用标准卡片且账号设置位于权限清单之前。 */
it('使用标准卡片，账号设置排在权限清单之前', async () => {
  vi.spyOn(authApi, 'fetchMe').mockResolvedValue(user('old@x.com'))
  const wrapper = mount(ProfilePage)
  await flushPromises()

  expect(wrapper.findAll('.dt-card')).toHaveLength(4)
  expect(wrapper.find('.dt-card__corner').exists()).toBe(false)
  expect(
    wrapper.findAll('.dt-card__title').map((title) => title.text()),
  ).toEqual(['编辑资料', '修改密码', '我的权限'])
})

/** 验证个人资料表单回填与并发编辑保留行为。 */
describe('个人资料表单回填', () => {
  /** 验证同步新邮箱后表单回填并提交新值。 */
  it('对齐到新邮箱后表单跟着换，保存时提交的是新值', async () => {
    vi.spyOn(authApi, 'fetchMe').mockResolvedValue(user('new@x.com'))
    const update = vi
      .spyOn(authApi, 'updateMe')
      .mockResolvedValue(user('new@x.com'))
    const wrapper = mount(ProfilePage)
    await flushPromises()
    expect(wrapper.findAll('input')[1]?.element.value).toBe('new@x.com')
    await wrapper.findAll('form')[0]?.trigger('submit')
    await flushPromises()
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'new@x.com' }),
    )
  })

  /** 验证用户修改表单后异步资料返回不覆盖输入。 */
  it('用户已经动过表单时不覆盖他的输入', async () => {
    /**
     * 结束待决的用户资料查询。
     * @param value 返回的用户资料。
     */
    let settle: (value: never) => void = () => undefined
    vi.spyOn(authApi, 'fetchMe').mockReturnValue(
      new Promise((resolve) => {
        settle = resolve
      }),
    )
    const wrapper = mount(ProfilePage)
    await wrapper.findAll('input')[2]?.setValue('13800000000')
    settle(user('new@x.com'))
    await flushPromises()
    expect(wrapper.findAll('input')[2]?.element.value).toBe('13800000000')
  })

  /** 验证保存期间继续编辑时保留最新草稿。 */
  it('保存资料请求在途期间继续编辑，返回后保留最新草稿不被覆盖', async () => {
    vi.spyOn(authApi, 'fetchMe').mockResolvedValue(user('old@x.com'))
    const gate: { release: (() => void) | null } = { release: null }
    vi.spyOn(authApi, 'updateMe').mockImplementation(
      () =>
        new Promise((resolve) => {
          gate.release = () =>
            resolve(user('old@x.com', { full_name: '爱丽丝 V1' }))
        }),
    )
    const wrapper = mount(ProfilePage)
    await flushPromises()

    await wrapper.findAll('input')[0]?.setValue('爱丽丝 V1')
    const savePromise = wrapper.findAll('form')[0]?.trigger('submit')
    await wrapper.findAll('input')[0]?.setValue('爱丽丝 V2')

    gate.release?.()
    await savePromise
    await flushPromises()

    expect(wrapper.findAll('input')[0]?.element.value).toBe('爱丽丝 V2')
  })

  /** 验证保存资料成功后直接用接口返回的用户对象更新本地状态，不重复拉取当前用户。 */
  it('保存成功后直接用返回的用户对象更新认证状态与本地缓存，不重复请求 fetchMe', async () => {
    const fetchMe = vi
      .spyOn(authApi, 'fetchMe')
      .mockResolvedValue(user('old@x.com'))
    const gate: { release: (() => void) | null } = { release: null }
    const update = vi.spyOn(authApi, 'updateMe').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          gate.release = () =>
            resolve(
              user('updated@x.com', {
                full_name: '爱丽丝（已更新）',
                phone: '13900000000',
              }),
            )
        }),
    )

    const wrapper = mount(ProfilePage)
    await flushPromises()
    expect(fetchMe).toHaveBeenCalledTimes(1)

    await wrapper.findAll('input')[0]?.setValue('爱丽丝（已更新）')
    await wrapper.findAll('input')[1]?.setValue('updated@x.com')
    await wrapper.findAll('input')[2]?.setValue('13900000000')

    const firstSubmit = wrapper.findAll('form')[0]?.trigger('submit')
    const secondSubmit = wrapper.findAll('form')[0]?.trigger('submit')
    expect(update).toHaveBeenCalledTimes(1)

    gate.release?.()
    await firstSubmit
    await secondSubmit
    await flushPromises()

    expect(fetchMe).toHaveBeenCalledTimes(1)
    expect(useAuthStore().user?.email).toBe('updated@x.com')
    expect(useAuthStore().user?.full_name).toBe('爱丽丝（已更新）')
    expect(localStorage.getItem(STORAGE_KEYS.user)).toContain('updated@x.com')
    expect(wrapper.text()).toContain('爱丽丝（已更新）')
    expect(wrapper.text()).toContain('资料已保存')

    useAuthStore().user = null
    update.mockResolvedValueOnce(user('fresh@x.com'))
    await wrapper.findAll('input')[1]?.setValue('fresh@x.com')
    await wrapper.findAll('form')[0]?.trigger('submit')
    await flushPromises()
    expect(useAuthStore().user?.email).toBe('fresh@x.com')
  })
})

/** 验证修改密码的本地校验与提示逻辑。 */
describe('改密码的本地校验', () => {
  /**
   * 填写密码表单并提交。
   * @param current 当前密码。
   * @param next 新密码。
   * @param confirm 确认新密码。
   */
  async function submitPasswords(
    current: string,
    next: string,
    confirm: string,
  ) {
    vi.spyOn(authApi, 'fetchMe').mockResolvedValue(user('old@x.com'))
    const change = vi.spyOn(authApi, 'changeMyPassword').mockResolvedValue()
    const wrapper = mount(ProfilePage)
    await flushPromises()
    const inputs = wrapper.findAll('input')
    await inputs[3]?.setValue(current)
    await inputs[4]?.setValue(next)
    await inputs[5]?.setValue(confirm)
    await wrapper.findAll('form')[1]?.trigger('submit')
    await flushPromises()
    return { wrapper, change }
  }

  /** 验证两次新密码不一致时不发起提交。 */
  it('两次新密码不一致就不发', async () => {
    const { wrapper, change } = await submitPasswords(
      'Old1234567',
      'New1234567',
      'New7654321',
    )
    expect(change).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('两次输入的新密码不一致')
  })

  /** 验证新旧密码相同时不发起提交。 */
  it('新旧相同就不发', async () => {
    const { wrapper, change } = await submitPasswords(
      'Same123456',
      'Same123456',
      'Same123456',
    )
    expect(change).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('新密码不能与当前密码相同')
  })

  /** 验证再次修改输入时收起成功提示。 */
  it('成功提示在下一次改动时收掉', async () => {
    const { wrapper } = await submitPasswords(
      'Old1234567',
      'New1234567',
      'New1234567',
    )
    expect(wrapper.text()).toContain('密码已修改')
    await wrapper.findAll('input')[3]?.setValue('x')
    expect(wrapper.text()).not.toContain('密码已修改')
  })

  /** 验证未修改资料与密码未满足条件时默认禁用提交按钮，满足条件后启用。 */
  it('未修改资料与空密码表单时默认禁用提交按钮，满足条件后启用', async () => {
    vi.spyOn(authApi, 'fetchMe').mockResolvedValue(user('old@x.com'))
    const wrapper = mount(ProfilePage)
    await flushPromises()

    const buttons = wrapper.findAll('button[type="submit"]')
    expect(buttons[0]?.attributes('disabled')).toBeDefined()
    expect(buttons[1]?.attributes('disabled')).toBeDefined()

    await wrapper.findAll('input')[0]?.setValue('爱丽丝（已改）')
    expect(buttons[0]?.attributes('disabled')).toBeUndefined()

    const inputs = wrapper.findAll('input')
    await inputs[3]?.setValue('Old1234567')
    await inputs[4]?.setValue('New1234567')
    await inputs[5]?.setValue('New1234567')
    expect(buttons[1]?.attributes('disabled')).toBeUndefined()
  })

  /** 验证具备目录查看权限时加载中文权限名，无权限时不发目录请求。 */
  it('按权限决定是否加载权限目录中文说明', async () => {
    const fetchCatalog = vi
      .spyOn(authApi, 'fetchPermissionCatalog')
      .mockResolvedValue({
        groups: [
          {
            key: 'user',
            label: '用户管理',
            items: [
              {
                code: 'user:view',
                name: '查看用户',
                description: '查看用户列表',
              },
            ],
          },
        ],
      } as never)

    vi.spyOn(authApi, 'fetchMe').mockResolvedValue(user('old@x.com'))
    mount(ProfilePage)
    await flushPromises()
    expect(fetchCatalog).not.toHaveBeenCalled()

    vi.spyOn(authApi, 'fetchMe').mockResolvedValue({
      username: 'alice',
      full_name: '爱丽丝',
      email: 'old@x.com',
      phone: '',
      is_active: true,
      role: { name: 'viewer' },
      role_permissions: ['user:view'],
      direct_permissions: [],
      permissions: ['user:view'],
    } as never)
    const wrapper = mount(ProfilePage)
    await flushPromises()
    expect(fetchCatalog).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('查看用户')
  })

  /** 验证保存资料与改密码按错误码展示对应中文提示。 */
  it('保存资料与改密码按错误码展示对应中文原因并保留失败提示', async () => {
    vi.spyOn(authApi, 'fetchMe').mockResolvedValue(user('old@x.com'))
    const update = vi
      .spyOn(authApi, 'updateMe')
      .mockRejectedValueOnce(
        new BizError(ERROR_CODES.conflict, 'dup', 409, 't'),
      )
      .mockRejectedValueOnce(
        new BizError(ERROR_CODES.validationFailed, '邮箱格式不对', 422, 't'),
      )
      .mockRejectedValueOnce(new Error('network'))
    const change = vi
      .spyOn(authApi, 'changeMyPassword')
      .mockRejectedValueOnce(
        new BizError(ERROR_CODES.invalidCredentials, 'bad', 401, 't'),
      )
      .mockRejectedValueOnce(new BizError(50000, '服务异常', 500, 't'))

    const wrapper = mount(ProfilePage)
    await flushPromises()

    await wrapper.findAll('form')[0]?.trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('该邮箱已被占用')

    await wrapper.findAll('form')[0]?.trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('邮箱格式不对')

    await wrapper.findAll('form')[0]?.trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('保存失败')
    expect(update).toHaveBeenCalledTimes(3)

    const inputs = wrapper.findAll('input')
    await inputs[3]?.setValue('Old1234567')
    await inputs[4]?.setValue('New1234567')
    await inputs[5]?.setValue('New1234567')
    await wrapper.findAll('form')[1]?.trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('当前密码不正确')

    await wrapper.findAll('form')[1]?.trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('服务异常')
    expect(change).toHaveBeenCalledTimes(2)
  })
})

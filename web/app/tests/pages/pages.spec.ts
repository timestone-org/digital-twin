/**
 * @fileoverview 验证个人资料页、首页退出、错误页返回入口与登录页时钟组件契约。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

import * as authApi from '@/api/auth'
import { BizError } from '@/api/client'
import ForbiddenPage from '@/pages/Forbidden/index.vue'
import HomePage from '@/pages/Home/index.vue'
import LoginClock from '@/pages/Login/components/LoginClock.vue'
import NotFoundPage from '@/pages/NotFound/index.vue'
import ProfilePage from '@/pages/Profile/index.vue'
import { useAuthStore } from '@/stores/auth'

const replace = vi.fn()

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  useRoute: () => ({ path: '/', query: {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

/**
 * 写入已登录用户与权限信息到认证状态。
 * @param permissions 角色授予的权限码列表
 * @param direct 单独授予的权限码列表
 */
function signIn(permissions: string[], direct: string[] = []): void {
  const auth = useAuthStore()
  auth.user = {
    username: 'admin',
    full_name: '管理员',
    email: 'a@e.com',
    phone: '',
    is_active: true,
    last_login_at: '2026-08-10T09:30:00.000Z',
    created_at: '2026-08-01T00:00:00.000Z',
    role: { name: 'admin', description: '内置超管' },
    role_permissions: permissions,
    direct_permissions: direct,
    permissions: [...new Set([...permissions, ...direct])],
  } as never
  auth.accessToken = 'token'
}

beforeEach(() => {
  setActivePinia(createPinia())
  replace.mockReset()
  vi.spyOn(authApi, 'fetchMe').mockResolvedValue({
    username: 'admin',
    role: { name: 'admin' },
    role_permissions: [],
    direct_permissions: [],
    permissions: [],
  } as never)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证首页退出登录交互。 */
describe('首页', () => {
  /** 验证点击导航退出按钮后跳转至登录页。 */
  it('退出入口在左侧导航条上，点了跳登录页', async () => {
    signIn(['user:view'])
    vi.spyOn(authApi, 'revokeSession').mockResolvedValue()
    const wrapper = mount(HomePage)
    await wrapper.find('[aria-label="退出登录"]').trigger('click')
    await flushPromises()
    expect(replace).toHaveBeenCalledWith({ name: 'login' })
  })
})

/** 验证个人资料页身份与权限展示。 */
describe('个人资料页 · 身份与权限', () => {
  /** 验证页面展示角色权限码列表。 */
  it('列出角色权限与直权', () => {
    signIn(['user:view', 'role:manage'])
    const wrapper = mount(ProfilePage)
    expect(wrapper.text()).toContain('user:view')
    expect(wrapper.text()).toContain('role:manage')
  })

  /** 验证无权限码时显示空状态提示。 */
  it('没有任何权限码时给出空态', () => {
    signIn([])
    expect(mount(ProfilePage).text()).toContain('当前账号没有任何权限码')
  })

  /** 验证身份卡片展示角色名称与启用状态。 */
  it('身份卡给出角色与启用状态', () => {
    signIn(['user:view'])
    const text = mount(ProfilePage).text()
    expect(text).toContain('管理员')
    expect(text).toContain('已启用')
  })

  /** 验证权限统计分别展示有效、角色与直权数量。 */
  it('三个计数把「来自角色」与「单独授予」分开', () => {
    signIn(['user:view', 'role:manage'], ['user:grant'])
    const counts = mount(ProfilePage)
      .find('[aria-label="权限计数"]')
      .findAll('dd')
    expect(counts.map((n) => n.text())).toEqual(['3', '2', '1'])
  })

  /** 验证页面挂载时拉取一次当前用户权限。 */
  it('挂载时对齐一次权限', () => {
    signIn(['user:view'])
    mount(ProfilePage)
    expect(authApi.fetchMe).toHaveBeenCalledTimes(1)
  })
})

/** 验证个人资料页表单提交与错误处理。 */
describe('个人资料页', () => {
  /** 验证表单预填当前用户的姓名与邮箱。 */
  it('预填当前用户的资料', () => {
    signIn([])
    const inputs = mount(ProfilePage).findAll('input')
    expect(inputs[0]?.element.value).toBe('管理员')
    expect(inputs[1]?.element.value).toBe('a@e.com')
  })

  /** 验证保存资料成功后展示反馈文案。 */
  it('保存成功后给出反馈', async () => {
    signIn([])
    vi.spyOn(authApi, 'updateMe').mockResolvedValue({} as never)
    const wrapper = mount(ProfilePage)
    await wrapper.findAll('form')[0]?.trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('资料已保存')
  })

  /** 验证邮箱冲突错误展示可读提示。 */
  it('邮箱冲突时给出可读文案', async () => {
    signIn([])
    vi.spyOn(authApi, 'updateMe').mockRejectedValue(
      new BizError(40004, '', 409, 't'),
    )
    const wrapper = mount(ProfilePage)
    await wrapper.findAll('form')[0]?.trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('该邮箱已被占用')
  })

  /** 验证修改密码成功后清空密码输入框。 */
  it('改密码成功后清空输入', async () => {
    signIn([])
    vi.spyOn(authApi, 'changeMyPassword').mockResolvedValue()
    const wrapper = mount(ProfilePage)
    const inputs = wrapper.findAll('input')
    await inputs[3]?.setValue('Old123456789')
    await inputs[4]?.setValue('New123456789')
    await inputs[5]?.setValue('New123456789')
    await wrapper.findAll('form')[1]?.trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('密码已修改')
    expect(wrapper.findAll('input')[3]?.element.value).toBe('')
  })

  /** 验证旧密码错误时展示可读提示。 */
  it('旧密码不对时给出可读文案', async () => {
    signIn([])
    vi.spyOn(authApi, 'changeMyPassword').mockRejectedValue(
      new BizError(40101, '', 401, 't'),
    )
    const wrapper = mount(ProfilePage)
    await wrapper.findAll('form')[1]?.trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('当前密码不正确')
  })
})

/** 验证错误页文案与返回首页操作。 */
describe('错误页', () => {
  /** 验证 403 页面说明无权限并支持返回首页。 */
  it('403 说明原因并给返回入口', async () => {
    const wrapper = mount(ForbiddenPage)
    expect(wrapper.text()).toContain('没有该操作的权限')
    await wrapper.find('button').trigger('click')
    expect(replace).toHaveBeenCalledWith('/')
  })

  /** 验证 404 页面说明不存在并支持返回首页。 */
  it('404 说明原因并给返回入口', async () => {
    const wrapper = mount(NotFoundPage)
    expect(wrapper.text()).toContain('页面不存在')
    await wrapper.find('button').trigger('click')
    expect(replace).toHaveBeenCalledWith('/')
  })
})

/** 验证登录页时钟展示与资源清理。 */
describe('登录页时钟', () => {
  /** 验证首帧渲染真实时钟且不含虚构指标。 */
  it('渲染时钟且不展示虚构的运行指标', () => {
    const wrapper = mount(LoginClock)
    expect(wrapper.text()).not.toContain('1.2K')
    expect(wrapper.text()).not.toContain('99.9%')
    expect(wrapper.text()).not.toContain('ONLINE')
    expect(wrapper.find('.login-clock__now').text()).not.toBe('')
  })

  /** 验证组件卸载时清除时钟定时器。 */
  it('卸载时清掉时钟定时器', () => {
    vi.useFakeTimers()
    const clearSpy = vi.spyOn(globalThis, 'clearInterval')
    const wrapper = mount(LoginClock)
    wrapper.unmount()
    expect(clearSpy).toHaveBeenCalled()
    vi.useRealTimers()
  })
})

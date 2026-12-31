/**
 * @fileoverview 登录页表单提交、错误文案归一、回跳校验与辅助提示测试。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ERROR_CODES } from '@dt/contracts'

import { BizError, TransportError } from '@/api/client'
import { takeProjects } from '@/features/dashboard/projectPrefetch'
import { useAuthStore } from '@/stores/auth'
import LoginPage from '@/pages/Login/index.vue'

const replace = vi.fn()
const query: Record<string, string> = {}

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace }),
  useRoute: () => ({ query }),
}))

/** 挂载登录页组件。 */
function mountPage() {
  return mount(LoginPage, {
    global: { stubs: { LoginBrandPanel: true } },
  })
}

/**
 * 填写账号密码并提交登录表单。
 * @param wrapper 组件包装器
 * @param username 用户名
 * @param password 密码
 */
async function fillAndSubmit(
  wrapper: ReturnType<typeof mountPage>,
  username = 'admin',
  password = 'Admin123456',
): Promise<void> {
  const inputs = wrapper.findAll('input')
  await inputs[0]?.setValue(username)
  await inputs[1]?.setValue(password)
  await wrapper.find('form').trigger('submit')
  await flushPromises()
}

beforeEach(() => {
  setActivePinia(createPinia())
  replace.mockReset()
  for (const key of Object.keys(query)) delete query[key]
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 登录页交互与校验相关测试。 */
describe('登录页', () => {
  /** 验证 HTTP 协议下展示连接未加密提示。 */
  it('HTTP 页面不宣称连接已加密', () => {
    const wrapper = mountPage()
    expect(window.location.protocol).toBe('http:')
    expect(wrapper.text()).toContain('当前连接未加密')
    expect(wrapper.text()).not.toContain('安全加密连接')
  })

  /** 验证页面渲染用户名与密码两个输入框。 */
  it('渲染用户名与密码两个输入框', () => {
    const wrapper = mountPage()
    expect(wrapper.findAll('input')).toHaveLength(2)
  })

  /** 验证输入框和提交按钮采用中号尺寸规格。 */
  it('登录输入框和提交按钮使用中号尺寸', () => {
    const wrapper = mountPage()
    expect(wrapper.findAll('.dt-input--md')).toHaveLength(2)
    expect(wrapper.find('button[type="submit"]').classes()).toContain(
      'dt-btn--md',
    )
  })

  /** 验证密码显隐按钮可键盘聚焦且点击时不抢夺输入框焦点。 */
  it('显隐按钮可通过 Tab 到达且鼠标按下不夺取输入焦点', async () => {
    const wrapper = mountPage()
    const reveal = wrapper.get<HTMLButtonElement>(
      'button[aria-label="显示密码"]',
    )
    expect(reveal.element.tabIndex).toBe(0)
    const event = new MouseEvent('mousedown', { cancelable: true })
    reveal.element.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    await reveal.trigger('click')
    expect(wrapper.find('input[name="password"]').attributes('type')).toBe(
      'text',
    )
    expect(reveal.element.tabIndex).toBe(0)
  })

  /** 验证表单未填写时提交按钮保持禁用。 */
  it('未填写时提交按钮禁用', () => {
    const wrapper = mountPage()
    expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBe(
      '',
    )
  })

  /** 验证登录成功后默认跳转至首页。 */
  it('登录成功后跳到首页', async () => {
    const auth = useAuthStore()
    vi.spyOn(auth, 'login').mockResolvedValue({} as never)
    const wrapper = mountPage()
    await fillAndSubmit(wrapper)
    expect(auth.login).toHaveBeenCalledWith('admin', 'Admin123456')
    expect(replace).toHaveBeenCalledWith('/')
  })

  /** 验证携带站内 returnUrl 时登录后回跳目标地址。 */
  it('带 returnUrl 时回跳原地址', async () => {
    query.returnUrl = '/profile'
    const auth = useAuthStore()
    vi.spyOn(auth, 'login').mockResolvedValue({} as never)
    await fillAndSubmit(mountPage())
    expect(replace).toHaveBeenCalledWith('/profile')
  })

  /** 验证外部地址 returnUrl 被拒绝并回落首页。 */
  it('外部地址的 returnUrl 被拒，回落首页', async () => {
    query.returnUrl = '//evil.example.com'
    const auth = useAuthStore()
    vi.spyOn(auth, 'login').mockResolvedValue({} as never)
    await fillAndSubmit(mountPage())
    expect(replace).toHaveBeenCalledWith('/')
  })

  /** 验证常见业务错误码映射为对应用户提示文案。 */
  it.each([
    [ERROR_CODES.invalidCredentials, '用户名或密码错误'],
    [ERROR_CODES.accountDisabled, '账号已停用，请联系管理员'],
    [ERROR_CODES.tooManyLoginAttempts, '登录失败次数过多，请稍后再试'],
  ])('错误码 %i 归一为对应文案', async (code, expected) => {
    const auth = useAuthStore()
    vi.spyOn(auth, 'login').mockRejectedValue(
      new BizError(code, '后端原文', 401, 'trace'),
    )
    const wrapper = mountPage()
    await fillAndSubmit(wrapper)
    expect(wrapper.find('[role="alert"]').text()).toContain(expected)
  })

  /** 验证网络异常时展示传输层错误提示。 */
  it('网络不可达时显示传输层文案', async () => {
    const auth = useAuthStore()
    vi.spyOn(auth, 'login').mockRejectedValue(
      new TransportError(0, '无法连接服务器，请检查网络'),
    )
    const wrapper = mountPage()
    await fillAndSubmit(wrapper)
    expect(wrapper.find('[role="alert"]').text()).toContain('无法连接服务器')
  })

  /** 验证登录失败提示具备无障碍警报语义。 */
  it('失败提示带 role=alert，读屏能感知', async () => {
    const auth = useAuthStore()
    vi.spyOn(auth, 'login').mockRejectedValue(
      new BizError(ERROR_CODES.invalidCredentials, '', 401, 't'),
    )
    const wrapper = mountPage()
    await fillAndSubmit(wrapper)
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
  })

  /** 验证开启大写锁定时显示提示信息。 */
  it('大写锁定开启时给出提示', async () => {
    const wrapper = mountPage()
    const input = wrapper.findAll('input')[0]?.element
    expect(input).toBeDefined()
    const event = new KeyboardEvent('keyup', { key: 'a' })
    Object.defineProperty(event, 'getModifierState', { value: () => true })
    input?.dispatchEvent(event)
    await flushPromises()
    expect(wrapper.text()).toContain('大写锁定已开启')
  })

  /** 验证密码默认隐藏且点击显隐按钮后切换为明文。 */
  it('密码默认不可见，点显隐后变明文', async () => {
    const wrapper = mountPage()
    const reveal = wrapper.find('button[aria-label="显示密码"]')
    expect(wrapper.findAll('input')[1]?.attributes('type')).toBe('password')
    await reveal.trigger('click')
    expect(wrapper.findAll('input')[1]?.attributes('type')).toBe('text')
  })

  /** 验证空表单、未知业务错误与非标准异常均显示兜底提示。 */
  it('空表单提交、未知业务错误与非标准异常均给出兜底提示', async () => {
    const auth = useAuthStore()
    const wrapper = mountPage()
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').text()).toContain(
      '请输入用户名和密码',
    )

    vi.spyOn(auth, 'login')
      .mockRejectedValueOnce(new BizError(50001, '自定义错因', 500, 't1'))
      .mockRejectedValueOnce(new Error('unexpected'))
    await fillAndSubmit(wrapper)
    expect(wrapper.find('[role="alert"]').text()).toContain('自定义错因')
    await fillAndSubmit(wrapper)
    expect(wrapper.find('[role="alert"]').text()).toContain('登录失败，请重试')
    wrapper.unmount()
  })
})

/** 验证认证成功后预取项目列表并在跳转期间展示加载提示。 */
it('认证成功后先取项目，跳转期间提示正在加载工作台', async () => {
  const api = await import('@/api/dashboard')
  const projects = vi
    .spyOn(api, 'listProjects')
    .mockResolvedValue({ items: [], total: 0, size: 100, page: 1 })
  const auth = useAuthStore()
  vi.spyOn(auth, 'login').mockResolvedValue({} as never)
  auth.user = { permissions: ['dashboard:view'] } as never
  /** 完成模拟页面跳转。 */
  let finish = () => {}
  replace.mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve
    }),
  )
  const wrapper = mountPage()
  await fillAndSubmit(wrapper)
  expect(projects).toHaveBeenCalledTimes(1)
  expect(wrapper.text()).toContain('正在加载工作台')
  await takeProjects(auth.user)
  expect(projects).toHaveBeenCalledTimes(1)
  await takeProjects(auth.user)
  expect(projects).toHaveBeenCalledTimes(2)
  finish()
  wrapper.unmount()
})

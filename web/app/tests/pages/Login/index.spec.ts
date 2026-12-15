/**
 * @fileoverview 登录页的行为契约：提交、失败文案按错误码归一、
 * 回跳只允许站内相对路径、大写锁定提示。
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

function mountPage() {
  return mount(LoginPage, {
    global: { stubs: { LoginBrandPanel: true } },
  })
}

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

describe('登录页', () => {
  it('HTTP 页面不宣称连接已加密', () => {
    const wrapper = mountPage()
    expect(window.location.protocol).toBe('http:')
    expect(wrapper.text()).toContain('当前连接未加密')
    expect(wrapper.text()).not.toContain('安全加密连接')
  })

  it('渲染用户名与密码两个输入框', () => {
    const wrapper = mountPage()
    expect(wrapper.findAll('input')).toHaveLength(2)
  })

  it('登录输入框和提交按钮使用中号尺寸', () => {
    const wrapper = mountPage()
    expect(wrapper.findAll('.dt-input--md')).toHaveLength(2)
    expect(wrapper.find('button[type="submit"]').classes()).toContain(
      'dt-btn--md',
    )
  })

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

  it('未填写时提交按钮禁用', () => {
    const wrapper = mountPage()
    expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBe(
      '',
    )
  })

  it('登录成功后跳到首页', async () => {
    const auth = useAuthStore()
    vi.spyOn(auth, 'login').mockResolvedValue({} as never)
    const wrapper = mountPage()
    await fillAndSubmit(wrapper)
    expect(auth.login).toHaveBeenCalledWith('admin', 'Admin123456')
    expect(replace).toHaveBeenCalledWith('/')
  })

  it('带 returnUrl 时回跳原地址', async () => {
    query.returnUrl = '/profile'
    const auth = useAuthStore()
    vi.spyOn(auth, 'login').mockResolvedValue({} as never)
    await fillAndSubmit(mountPage())
    expect(replace).toHaveBeenCalledWith('/profile')
  })

  it('外部地址的 returnUrl 被拒，回落首页', async () => {
    query.returnUrl = '//evil.example.com'
    const auth = useAuthStore()
    vi.spyOn(auth, 'login').mockResolvedValue({} as never)
    await fillAndSubmit(mountPage())
    expect(replace).toHaveBeenCalledWith('/')
  })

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

  it('网络不可达时显示传输层文案', async () => {
    const auth = useAuthStore()
    vi.spyOn(auth, 'login').mockRejectedValue(
      new TransportError(0, '无法连接服务器，请检查网络'),
    )
    const wrapper = mountPage()
    await fillAndSubmit(wrapper)
    expect(wrapper.find('[role="alert"]').text()).toContain('无法连接服务器')
  })

  it('失败提示带 role=alert，读屏能感知', async () => {
    const auth = useAuthStore()
    vi.spyOn(auth, 'login').mockRejectedValue(
      new BizError(ERROR_CODES.invalidCredentials, '', 401, 't'),
    )
    const wrapper = mountPage()
    await fillAndSubmit(wrapper)
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
  })

  it('大写锁定开启时给出提示', async () => {
    const wrapper = mountPage()
    const input = wrapper.findAll('input')[0]?.element
    expect(input).toBeDefined()
    // ⚠ 不能靠 `trigger('keyup', { getModifierState })` 传：VTU 是把选项
    // Object.assign 到事件上的，而 getModifierState 是原型上的只读方法，
    // 赋值静默失败、组件永远读到 false。只能自己造事件并定义这个属性。
    const event = new KeyboardEvent('keyup', { key: 'a' })
    Object.defineProperty(event, 'getModifierState', { value: () => true })
    input?.dispatchEvent(event)
    await flushPromises()
    expect(wrapper.text()).toContain('大写锁定已开启')
  })

  it('密码默认不可见，点显隐后变明文', async () => {
    const wrapper = mountPage()
    const reveal = wrapper.find('button[aria-label="显示密码"]')
    expect(wrapper.findAll('input')[1]?.attributes('type')).toBe('password')
    await reveal.trigger('click')
    expect(wrapper.findAll('input')[1]?.attributes('type')).toBe('text')
  })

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

it('认证成功后先取项目，跳转期间提示正在加载工作台', async () => {
  const api = await import('@/api/dashboard')
  const projects = vi
    .spyOn(api, 'listProjects')
    .mockResolvedValue({ items: [], total: 0, size: 100, page: 1 })
  const auth = useAuthStore()
  vi.spyOn(auth, 'login').mockResolvedValue({} as never)
  auth.user = { permissions: ['dashboard:view'] } as never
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

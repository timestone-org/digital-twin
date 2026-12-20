/** @fileoverview 路由匹配测试弹窗的入口开关、预演判定结果、输入交互与全量规则加载测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { AuthUser, RouteRule } from '@dt/contracts'

import * as admin from '@/api/admin'
import RuleMatcher from '@/pages/System/RouteRules/components/RuleMatcher.vue'
import { useAuthStore } from '@/stores/auth'

/**
 * 构造路由规则测试数据。
 *
 * @param over 需要覆盖的规则字段。
 */
function rule(over: Partial<RouteRule> = {}): RouteRule {
  return {
    id: 'r',
    path_pattern: '/api/v1/auth/users*',
    http_method: 'GET',
    permission_codes: ['user:view'],
    match_mode: 'all',
    priority: 965,
    is_enabled: true,
    is_builtin: true,
    description: null,
    created_at: '',
    updated_at: '',
    ...over,
  }
}

/**
 * 设置当前登录用户的权限码集合。
 *
 * @param codes 当前账号持有的权限码列表。
 */
function signIn(codes: string[]): void {
  const user: AuthUser = {
    id: 'u1',
    username: 'alice',
    email: 'alice@example.com',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: '',
    updated_at: '',
    role: { id: 'r1', name: 'admin', description: null, is_builtin: true },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  }
  useAuthStore().user = user
}

/**
 * 模拟规则列表接口并挂载路由匹配测试组件。
 *
 * @param rules 模拟返回的路由规则列表。
 */
function render(rules: RouteRule[]) {
  vi.spyOn(admin, 'listRouteRules').mockResolvedValue({
    items: rules,
    page: 1,
    size: 200,
    total: rules.length,
  })
  return mount(RuleMatcher, {
    attachTo: document.body,
    global: { stubs: { teleport: true } },
  })
}

/** 路由匹配测试组件挂载包装器类型。 */
type Matcher = ReturnType<typeof render>

/**
 * 获取打开测试弹窗的触发按钮。
 *
 * @param wrapper 组件挂载包装器。
 */
function launcher(wrapper: Matcher) {
  return wrapper.find('button')
}

/**
 * 按精确按钮文本查找按钮元素。
 *
 * @param wrapper 组件挂载包装器。
 * @param text 目标按钮文本。
 */
function buttonByText(wrapper: Matcher, text: string) {
  return wrapper.findAll('button').find((node) => node.text().trim() === text)
}

/**
 * 挂载组件并打开路由匹配测试弹窗。
 *
 * @param rules 模拟返回的路由规则列表。
 */
async function openDialog(rules: RouteRule[]): Promise<Matcher> {
  const wrapper = render(rules)
  await launcher(wrapper).trigger('click')
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  setActivePinia(createPinia())
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
})

/** 路由匹配测试弹窗入口与开关行为测试。 */
describe('RuleMatcher 的入口', () => {
  /** 验证页面默认仅展示触发按钮而不常驻表单。 */
  it('页面上只留一个触发按钮，试算表单不常驻', () => {
    signIn(['user:view'])
    const wrapper = render([rule()])
    expect(launcher(wrapper).text()).toContain('路由匹配测试')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(wrapper.find('input').exists()).toBe(false)
  })

  /** 验证点击触发按钮后打开包含表单的弹窗。 */
  it('点按钮打开弹窗，表单在弹窗里', async () => {
    signIn(['user:view'])
    const wrapper = await openDialog([rule()])
    const dialog = wrapper.find('[role="dialog"]')
    expect(dialog.exists()).toBe(true)
    expect(dialog.attributes('aria-modal')).toBe('true')
    expect(dialog.attributes('aria-label')).toBe('路由匹配测试')
    expect(wrapper.find('input').exists()).toBe(true)
  })

  /** 验证点击关闭按钮收起弹窗。 */
  it('点关闭收起弹窗', async () => {
    signIn(['user:view'])
    const wrapper = await openDialog([rule()])
    await buttonByText(wrapper, '关闭')?.trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })

  /** 验证按下 Escape 键收起弹窗。 */
  it('按 Esc 收起弹窗', async () => {
    signIn(['user:view'])
    const wrapper = await openDialog([rule()])
    await wrapper.find('.dt-modal').trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })

  /** 验证关闭弹窗后焦点回到触发按钮。 */
  it('关闭后焦点归还触发按钮', async () => {
    signIn(['user:view'])
    const wrapper = render([rule()])
    const button = launcher(wrapper).element
    button.focus()
    await launcher(wrapper).trigger('click')
    await flushPromises()
    expect(document.activeElement).not.toBe(button)
    await buttonByText(wrapper, '关闭')?.trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(button)
  })

  /** 验证重新打开弹窗时保留上次输入的路径。 */
  it('关掉再打开保留上次输入的路径', async () => {
    signIn(['user:view'])
    const wrapper = await openDialog([rule()])
    await wrapper.find('input').setValue('/api/v1/auth/roles')
    await buttonByText(wrapper, '关闭')?.trigger('click')
    await flushPromises()
    await launcher(wrapper).trigger('click')
    await flushPromises()
    expect(wrapper.find('input').element.value).toBe('/api/v1/auth/roles')
  })
})

/** 路由匹配测试预演判定结果展示测试。 */
describe('RuleMatcher 的判定结果', () => {
  /** 验证具备所需权限码时显示放行及命中规则信息。 */
  it('持有所需码时预演放行，并显示命中的规则', async () => {
    signIn(['user:view'])
    const wrapper = await openDialog([rule()])
    expect(wrapper.text()).toContain('放行')
    expect(wrapper.text()).toContain('/api/v1/auth/users*')
    expect(wrapper.text()).toContain('priority 965')
  })

  /** 验证缺少所需权限码时提示 403 拒绝。 */
  it('权限不足时明确说 403', async () => {
    signIn([])
    const wrapper = await openDialog([rule()])
    expect(wrapper.text()).toContain('权限不足 → 403')
  })

  /** 验证无匹配规则时提示默认拒绝结果。 */
  it('没有规则命中时说明按 fail-closed 拒绝', async () => {
    signIn(['user:view'])
    const wrapper = await openDialog([])
    expect(wrapper.text()).toContain('无规则命中')
    expect(wrapper.text()).toContain('请求将被拒绝')
  })

  /** 验证空权限码规则对已登录用户显示放行。 */
  it('空码规则对任意已登录用户放行', async () => {
    signIn([])
    const wrapper = await openDialog([rule({ permission_codes: [] })])
    expect(wrapper.text()).toContain('放行')
  })

  /** 验证界面明示结果为前端预演且以服务端判定为准。 */
  it('标明结果是按前端持有的码预演、真判定在服务端', async () => {
    signIn(['user:view'])
    const wrapper = await openDialog([rule()])
    expect(wrapper.text()).toContain('本次测试使用当前账号的 1 个权限码')
    expect(wrapper.text()).toContain('实际访问权限以服务端判定为准')
  })
})

/** 路由匹配测试弹窗输入交互测试。 */
describe('RuleMatcher 的弹窗输入', () => {
  /**
   * 在弹窗下拉中选择指定 HTTP 方法。
   *
   * @param wrapper 组件挂载包装器。
   * @param label 目标方法名称。
   */
  async function pickMethod(wrapper: Matcher, label: string): Promise<void> {
    await wrapper.find('.dt-select__trigger').trigger('click')
    await flushPromises()
    const option = wrapper
      .findAll('.dt-select-menu__item')
      .find((node) => node.text().trim() === label)
    await option?.trigger('click')
    await flushPromises()
  }

  /** 验证修改测试路径会实时更新判定结果。 */
  it('改路径后判定结果跟着变', async () => {
    signIn(['user:view'])
    const wrapper = await openDialog([rule()])
    await wrapper.find('input').setValue('/api/v1/auth/nothing-matches')
    expect(wrapper.text()).toContain('无规则命中')
  })

  /** 验证切换 HTTP 方法会同步更新判定结果。 */
  it('在弹窗里能选到方法，判定跟着换', async () => {
    signIn(['user:view'])
    const wrapper = await openDialog([rule()])
    expect(wrapper.text()).toContain('放行')
    await pickMethod(wrapper, 'POST')
    expect(wrapper.find('.dt-select__trigger').text()).toContain('POST')
    expect(wrapper.text()).toContain('无规则命中')
  })

  /** 验证方法选择下拉框不渲染搜索输入框。 */
  it('方法下拉不给搜索框——它会把焦点带出弹窗的焦点陷阱', async () => {
    signIn(['user:view'])
    const wrapper = await openDialog([rule()])
    await wrapper.find('.dt-select__trigger').trigger('click')
    await flushPromises()
    expect(wrapper.find('.dt-select-menu__search').exists()).toBe(false)
  })
})

/** 路由匹配测试全量规则加载与异常处理测试。 */
describe('RuleMatcher 对着全量规则判定', () => {
  /** 验证分页拉取全部启用规则后再执行匹配判定。 */
  it('翻页拉全启用规则：赢家在第二页也判得出来', async () => {
    signIn(['user:view'])
    const high = Array.from({ length: 200 }, (_, index) =>
      rule({
        id: `h${index}`,
        path_pattern: `/api/v1/other${index}`,
        priority: 990,
      }),
    )
    const winner = rule({ id: 'w', path_pattern: '/api/v1/x/y', priority: 10 })
    const spy = vi
      .spyOn(admin, 'listRouteRules')
      .mockResolvedValueOnce({ items: high, page: 1, size: 200, total: 201 })
      .mockResolvedValueOnce({
        items: [winner],
        page: 2,
        size: 200,
        total: 201,
      })
    const wrapper = mount(RuleMatcher, {
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
    await launcher(wrapper).trigger('click')
    await flushPromises()
    await wrapper.find('input').setValue('/api/v1/x/y')
    expect(spy).toHaveBeenCalledWith({ is_enabled: true, page: 1, size: 200 })
    expect(spy).toHaveBeenCalledWith({ is_enabled: true, page: 2, size: 200 })
    expect(wrapper.text()).toContain('放行')
    expect(wrapper.text()).toContain('priority 10')
  })

  /** 验证规则加载失败时提示错误且不显示虚假判定结果。 */
  it('加载失败时说清楚，不给出假判定', async () => {
    signIn(['user:view'])
    vi.spyOn(admin, 'listRouteRules').mockRejectedValue(new Error('down'))
    const wrapper = mount(RuleMatcher, {
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
    await launcher(wrapper).trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('规则加载失败')
    expect(wrapper.text()).not.toContain('无规则命中')
  })
})

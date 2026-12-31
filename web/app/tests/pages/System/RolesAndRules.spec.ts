/** @fileoverview 角色管理页与路由规则页的列表、卡片、权限路径、危险确认与交互测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { RoleSummary, RouteRule } from '@dt/contracts'
import {
  DtConfirmHost,
  DtSelect,
  DtToastHost,
  useConfirm,
  useToast,
} from '@dt/ui'

import * as admin from '@/api/admin'
import * as authApi from '@/api/auth'
import { __resetPermissionCatalog } from '@/features/permissions/usePermissionCatalog'
import RolesPage from '@/pages/System/Roles/index.vue'
import RouteRulesPage from '@/pages/System/RouteRules/index.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/system/roles', query: {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

/**
 * 构造角色摘要测试数据。
 *
 * @param over 需要覆盖的角色字段。
 */
function role(over: Partial<RoleSummary> = {}): RoleSummary {
  return {
    id: 'r1',
    name: 'viewer',
    description: '只读用户',
    is_builtin: true,
    created_at: '',
    updated_at: '',
    permissions: ['user:view'],
    user_count: 2,
    ...over,
  }
}

/**
 * 构造路由规则测试数据。
 *
 * @param over 需要覆盖的规则字段。
 */
function rule(over: Partial<RouteRule> = {}): RouteRule {
  return {
    id: 'x1',
    path_pattern: '/api/v1/auth/sessions*',
    http_method: '*',
    permission_codes: [],
    match_mode: 'all',
    priority: 995,
    is_enabled: true,
    is_builtin: true,
    description: '登录/刷新/登出',
    created_at: '',
    updated_at: '',
    ...over,
  }
}

/**
 * 设置当前登录账号的权限码集合。
 *
 * @param codes 账号持有的权限码列表。
 */
function signIn(codes: string[]): void {
  const auth = useAuthStore()
  auth.user = { permissions: codes, role: { name: 'admin' } } as never
  auth.accessToken = 'token'
}

beforeEach(() => {
  setActivePinia(createPinia())
})

enableAutoUnmount(afterEach)

beforeEach(() => {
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

/** 挂载全局确认与提示宿主组件。 */
function mountHosts(): void {
  mount(DtConfirmHost)
  mount(DtToastHost)
}

/**
 * 按指定权限与角色列表挂载角色管理页。
 *
 * @param codes 当前账号持有的权限码列表。
 * @param items 模拟返回的角色列表。
 */
async function renderRoles(codes: string[], items: RoleSummary[]) {
  vi.spyOn(admin, 'listRoles').mockResolvedValue({
    items,
    page: 1,
    size: 100,
    total: items.length,
  })
  signIn(codes)
  const wrapper = mount(RolesPage)
  await flushPromises()
  return wrapper
}

/**
 * 按指定权限挂载包含单条可删规则的路由规则页。
 *
 * @param codes 当前账号持有的权限码列表。
 */
async function renderRules(codes: string[]) {
  vi.spyOn(admin, 'listRouteRules').mockResolvedValue({
    items: [rule({ is_builtin: false })],
    page: 1,
    size: 200,
    total: 1,
  })
  signIn(codes)
  const wrapper = mount(RouteRulesPage)
  await flushPromises()
  return wrapper
}

/**
 * 在弹窗中点击包含指定文本的按钮。
 *
 * @param text 目标按钮包含的文本。
 */
async function clickInConfirm(text: string): Promise<void> {
  const button = [...document.querySelectorAll('button')].find((node) =>
    node.textContent?.includes(text),
  )
  button?.click()
  await flushPromises()
}

/** 角色管理页基础展示与入口控制测试。 */
describe('角色管理页', () => {
  beforeEach(() => {
    vi.spyOn(admin, 'listRoles').mockResolvedValue({
      items: [role(), role({ id: 'r2', name: 'ops', is_builtin: false })],
      page: 1,
      size: 100,
      total: 2,
    })
  })

  /**
   * 按指定权限码挂载角色管理页。
   *
   * @param codes 当前账号持有的权限码列表。
   */
  async function render(codes: string[]) {
    signIn(codes)
    const wrapper = mount(RolesPage)
    await flushPromises()
    return wrapper
  }

  /** 验证页面列出角色名称、持有权限码及内置标记。 */
  it('列出角色与它持有的码', async () => {
    const wrapper = await render(['user:view'])
    expect(wrapper.text()).toContain('viewer')
    expect(wrapper.text()).toContain('user:view')
    expect(wrapper.text()).toContain('内置')
  })

  /** 验证只读账号不显示新建角色入口。 */
  it('只读账号看不到写入口', async () => {
    const wrapper = await render(['user:view'])
    expect(wrapper.text()).not.toContain('新建角色')
  })

  /** 验证内置角色不提供删除与设置权限入口。 */
  it('内置角色不给删除与改权限的入口', async () => {
    const wrapper = await render(['user:view', 'role:manage'])
    expect(wrapper.findAll('[aria-label="删除角色"]')).toHaveLength(1)
    expect(wrapper.findAll('[aria-label="设置权限"]')).toHaveLength(1)
  })

  /** 验证内置角色仍保留编辑描述入口。 */
  it('内置角色仍可编辑（只为改描述）', async () => {
    const wrapper = await render(['user:view', 'role:manage'])
    expect(wrapper.findAll('[aria-label="编辑角色"]')).toHaveLength(2)
  })
})

/** 角色管理页卡片视图展示与交互测试。 */
describe('角色管理页 · 专属卡片', () => {
  /**
   * 挂载角色管理页默认卡片视图。
   *
   * @param codes 当前账号持有的权限码列表。
   * @param items 模拟返回的角色列表。
   */
  async function renderCards(
    codes: string[] = ['user:view', 'role:manage'],
    items: RoleSummary[] = [role()],
  ) {
    return await renderRoles(codes, items)
  }

  /** 验证使用角色专属卡片渲染。 */
  it('用的是角色专属卡，不是通用的字段表卡', async () => {
    const wrapper = await renderCards()
    expect(wrapper.find('.role-card').exists()).toBe(true)
    expect(wrapper.find('dl.dt-data-view__fields').exists()).toBe(false)
  })

  /** 验证角色卡片完整展示名称、内置标记、账号数与权限码摘要。 */
  it('卡上四件事一次说清：角色名、内置标记、账号数与权限码摘要', async () => {
    const wrapper = await renderCards()
    const card = wrapper.find('.role-card')
    expect(card.text()).toContain('viewer')
    expect(card.text()).toContain('内置')
    expect(card.text()).toContain('账号数')
    expect(card.text()).toContain('2')
    expect(card.text()).toContain('共 1 个')
    expect(card.text()).toContain('user:view')
  })

  /** 验证无关联账号时显示「无账号」。 */
  it('账号数为 0 写成「无账号」而不是留一个孤零零的 0', async () => {
    const wrapper = await renderCards(['user:view'], [role({ user_count: 0 })])
    expect(wrapper.find('.role-card').text()).toContain('无账号')
  })

  /** 验证缺失描述时显示默认占位文案。 */
  it('没有描述时副标识不消失，落成「未填写描述」', async () => {
    const wrapper = await renderCards(
      ['user:view'],
      [role({ description: null })],
    )
    expect(wrapper.find('.role-card').text()).toContain('未填写描述')
  })

  /** 验证空权限码集合展示明确状态提示。 */
  it('空码集在卡上是一条已知事实，不是占位符', async () => {
    const wrapper = await renderCards(
      ['user:view'],
      [role({ is_builtin: false, permissions: [] })],
    )
    const card = wrapper.find('.role-card')
    expect(card.text()).toContain('共 0 个')
    expect(card.text()).toContain('尚未配置权限码')
  })

  /** 验证卡片与表格视图均按字典序排列权限码。 */
  it('权限码按字典序排，两种视图顺序一致', async () => {
    const items = [role({ permissions: ['user:view', 'role:manage'] })]
    const wrapper = await renderCards(['user:view'], items)
    const inCard = wrapper.find('.code-chips').text()
    expect(inCard.indexOf('role:manage')).toBeLessThan(
      inCard.indexOf('user:view'),
    )
    await wrapper.find('[aria-label="表格视图"]').trigger('click')
    expect(wrapper.find('.code-chips').text()).toBe(inCard)
  })

  /** 验证权限码超过 6 个时折叠并支持展开查看。 */
  it('码多于 6 个时收成 +N，展开后一个都不少', async () => {
    const many = ['a:1', 'b:2', 'c:3', 'd:4', 'e:5', 'f:6', 'g:7', 'h:8']
    const wrapper = await renderCards(
      ['user:view'],
      [role({ permissions: many })],
    )
    const chips = wrapper.find('.code-chips')
    expect(chips.text()).toContain('+2')
    expect(wrapper.find('.role-card').text()).toContain('共 8 个')
    for (const code of many) expect(chips.text()).toContain(code)
    expect(chips.findAll('details')).toHaveLength(1)
  })

  /** 验证内置角色卡片展示不可修改提示及可用操作入口。 */
  it('内置角色的卡把「为什么改不了」写在找入口的地方', async () => {
    const wrapper = await renderCards()
    const card = wrapper.find('.role-card')
    expect(card.text()).toContain('内置角色不可修改')
    expect(card.find('[aria-label="查看权限"]').exists()).toBe(true)
    expect(card.find('[aria-label="以此为模板新建角色"]').exists()).toBe(true)
    expect(card.find('[aria-label="设置权限"]').exists()).toBe(false)
    expect(card.find('[aria-label="删除角色"]').exists()).toBe(false)
  })

  /** 验证只读账号在角色卡片上仅见查看权限入口。 */
  it('只读账号的卡上仍有权限入口，四颗写钮都不在', async () => {
    const wrapper = await renderCards(['user:view'])
    const card = wrapper.find('.role-card')
    expect(card.find('[aria-label="查看权限"]').exists()).toBe(true)
    expect(card.find('[aria-label="以此为模板新建角色"]').exists()).toBe(false)
    expect(card.find('[aria-label="编辑角色"]').exists()).toBe(false)
    expect(card.find('[aria-label="删除角色"]').exists()).toBe(false)
  })

  /** 验证卡片与表格视图提供的操作入口保持一致。 */
  it('两种视图的入口逐个对应，不各写一套', async () => {
    const wrapper = await renderCards(
      ['user:view', 'role:manage'],
      [role(), role({ id: 'r2', name: 'ops', is_builtin: false })],
    )
    const inCards = wrapper.findAll('[aria-label="以此为模板新建角色"]').length
    expect(inCards).toBe(2)
    await wrapper.find('[aria-label="表格视图"]').trigger('click')
    expect(wrapper.findAll('[aria-label="以此为模板新建角色"]')).toHaveLength(
      inCards,
    )
  })
})

/** 角色授权弹窗与克隆路径测试。 */
describe('角色授权的可达路径', () => {
  /**
   * 挂载角色管理页及全局反馈宿主。
   *
   * @param codes 当前账号持有的权限码列表。
   * @param items 模拟返回的角色列表。
   */
  async function open(codes: string[], items: RoleSummary[] = [role()]) {
    const wrapper = await renderRoles(codes, items)
    mountHosts()
    return wrapper
  }

  /** 验证内置角色点击查看权限打开只读弹窗。 */
  it('内置角色点权限入口打开的是只读弹窗，且没有保存', async () => {
    const wrapper = await open(['user:view', 'role:manage'])
    await wrapper.find('[aria-label="查看权限"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('由系统统一维护')
    expect(document.body.textContent).toContain('服务启动时会同步内置定义')
    const labels = [...document.querySelectorAll('button')].map((node) =>
      node.textContent?.trim(),
    )
    expect(labels).not.toContain('保存')
  })

  /** 验证拥有管理权限时自定义角色可保存排序后的权限码。 */
  it('自定义角色 + role:manage 打开的仍是可写弹窗，保存落排序后的码', async () => {
    const save = vi.spyOn(admin, 'setRolePermissions').mockResolvedValue(role())
    const wrapper = await open(
      ['role:manage'],
      [
        role({
          id: 'r2',
          name: 'ops',
          is_builtin: false,
          permissions: ['user:view', 'role:manage'],
        }),
      ],
    )
    await wrapper.find('[aria-label="设置权限"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('设置角色权限')
    await clickInConfirm('保存')
    expect(save).toHaveBeenCalledWith('r2', ['role:manage', 'user:view'])
  })

  /** 验证缺少管理权限时自定义角色权限弹窗退为只读并提示缺码。 */
  it('自定义角色但缺 role:manage 时，权限入口退成只读并说清缺什么', async () => {
    const wrapper = await open(
      ['user:view'],
      [role({ id: 'r2', name: 'ops', is_builtin: false })],
    )
    await wrapper.find('[aria-label="设置权限"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain(
      '缺少「管理角色与角色权限」（role:manage）权限',
    )
  })

  /** 验证从内置角色克隆时自动预填建议名称与权限码并可创建。 */
  it('内置角色一键克隆：名称带 _copy 后缀、码集原样预填、保存落创建', async () => {
    const create = vi
      .spyOn(admin, 'createRole')
      .mockResolvedValue(role({ id: 'r9', name: 'viewer_copy' }))
    const wrapper = await open(['role:manage'])
    await wrapper.find('[aria-label="以此为模板新建角色"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('新建角色')
    expect(document.body.textContent).toContain(
      '已预填 1 个来自「viewer」的权限码',
    )
    const name = document.querySelectorAll('input')[0] as HTMLInputElement
    expect(name.value).toBe('viewer_copy')
    await clickInConfirm('保存')
    expect(create).toHaveBeenCalledWith({
      name: 'viewer_copy',
      description: '只读用户',
      codes: ['user:view'],
    })
    expect(admin.listRoles).toHaveBeenCalledTimes(2)
  })

  /** 验证弹窗内克隆与行内克隆提交一致的创建载荷。 */
  it('只读弹窗里的克隆与行内克隆走同一条路，载荷一致', async () => {
    const create = vi.spyOn(admin, 'createRole').mockResolvedValue(role())
    const wrapper = await open(['role:manage'])

    await wrapper.find('[aria-label="以此为模板新建角色"]').trigger('click')
    await flushPromises()
    await clickInConfirm('保存')
    const fromRow = create.mock.calls[0]?.[0]
    expect(fromRow).toMatchObject({ name: 'viewer_copy', codes: ['user:view'] })

    create.mockClear()
    await wrapper.find('[aria-label="查看权限"]').trigger('click')
    await flushPromises()
    await clickInConfirm('以此为模板新建角色')
    await clickInConfirm('保存')
    expect(create.mock.calls[0]?.[0]).toEqual(fromRow)
  })

  /** 验证克隆名称建议自动跳过已占用名称。 */
  it('克隆时已占用的名字会跳号，但那只是建议不是校验', async () => {
    const create = vi.spyOn(admin, 'createRole').mockResolvedValue(role())
    const wrapper = await open(
      ['role:manage'],
      [role(), role({ id: 'r2', name: 'viewer_copy', is_builtin: false })],
    )
    await wrapper
      .findAll('[aria-label="以此为模板新建角色"]')[0]
      ?.trigger('click')
    await flushPromises()
    await clickInConfirm('保存')
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'viewer_copy2' }),
    )
  })

  /** 验证编辑角色弹窗正确回显当前行角色名称。 */
  it('点编辑带出这一行的角色名——prop 改名写漏时只有这条会红', async () => {
    const wrapper = await open(
      ['role:manage'],
      [role({ is_builtin: false, name: 'ops' })],
    )
    await wrapper.find('[aria-label="编辑角色"]').trigger('click')
    await flushPromises()
    const name = document.querySelectorAll('input')[0] as HTMLInputElement
    expect(name.value).toBe('ops')
  })
})

/** 路由规则页基础展示与权限入口测试。 */
describe('路由规则页', () => {
  beforeEach(() => {
    vi.spyOn(admin, 'listRouteRules').mockResolvedValue({
      items: [
        rule(),
        rule({
          id: 'x2',
          is_builtin: false,
          permission_codes: ['user:view'],
          priority: 965,
        }),
      ],
      page: 1,
      size: 200,
      total: 2,
    })
  })

  /**
   * 按指定权限码挂载路由规则页。
   *
   * @param codes 当前账号持有的权限码列表。
   */
  async function render(codes: string[]) {
    signIn(codes)
    const wrapper = mount(RouteRulesPage)
    await flushPromises()
    return wrapper
  }

  /** 验证空权限码规则显示为「任意登录用户」。 */
  it('空码规则显示成「任意登录用户」而不是留白', async () => {
    const wrapper = await render(['route_rule:view'])
    expect(wrapper.text()).toContain('任意登录用户')
  })

  /** 验证页面展示规则优先级与路径模式。 */
  it('列出优先级与路径模式', async () => {
    const wrapper = await render(['route_rule:view'])
    expect(wrapper.text()).toContain('995')
    expect(wrapper.text()).toContain('/api/v1/auth/sessions*')
  })

  /** 验证只读账号隐藏规则写操作入口。 */
  it('只读账号看不到写入口', async () => {
    const wrapper = await render(['route_rule:view'])
    expect(wrapper.text()).not.toContain('新增规则')
    expect(wrapper.find('[aria-label="删除规则"]').exists()).toBe(false)
  })

  /** 验证具备管理权限时展示规则写操作入口并对内置规则隐藏删除按钮。 */
  it('持 route_rule:manage 才出现写入口，内置规则隐藏删除按钮', async () => {
    const wrapper = await render(['route_rule:view', 'route_rule:manage'])
    expect(wrapper.text()).toContain('新增规则')
    expect(wrapper.findAll('[aria-label="编辑规则"]')).toHaveLength(2)
    expect(wrapper.findAll('[aria-label="停用"]')).toHaveLength(2)
    expect(wrapper.findAll('[aria-label="删除规则"]')).toHaveLength(1)
  })

  /** 验证路由匹配测试入口位于页面顶栏操作区。 */
  it('「试一条路径」与主操作同处顶栏，不单占内容区一行', async () => {
    const wrapper = await render(['route_rule:view', 'route_rule:manage'])
    const header = wrapper.find('header')
    expect(header.text()).toContain('路由匹配测试')
    expect(header.text()).toContain('新增规则')
    const body = wrapper.find('main')
    expect(body.exists()).toBe(true)
    expect(body.text()).not.toContain('路由匹配测试')
  })

  /** 验证只读账号也可访问路由匹配测试入口。 */
  it('试算不改数据，只读账号也有这个入口', async () => {
    const wrapper = await render(['route_rule:view'])
    expect(wrapper.find('header').text()).toContain('路由匹配测试')
  })

  /** 验证确认停用规则后会更新状态并刷新列表。 */
  it('停用规则会重新拉列表', async () => {
    const update = vi
      .spyOn(admin, 'updateRouteRule')
      .mockResolvedValue(rule({ is_enabled: false }))
    const wrapper = await render(['route_rule:view', 'route_rule:manage'])
    await wrapper.findAll('[aria-label="停用"]')[0]?.trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(update).toHaveBeenCalledWith('x1', { is_enabled: false })
    expect(admin.listRouteRules).toHaveBeenCalledTimes(2)
  })
})

/** 危险操作二次确认测试。 */
describe('危险操作的二次确认', () => {
  /** 验证删除角色前提示关联账号数且取消时不发送请求。 */
  it('删角色要确认，且说清楚它下面还有多少账号', async () => {
    const remove = vi.spyOn(admin, 'deleteRole').mockResolvedValue()
    const wrapper = await renderRoles(
      ['role:manage'],
      [role({ is_builtin: false, user_count: 3 })],
    )
    mountHosts()
    await wrapper.find('[aria-label="删除角色"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('仍关联 3 个账号')
    await clickInConfirm('取消')
    expect(remove).not.toHaveBeenCalled()
  })

  /** 验证确认删除无账号角色后调用删除并提示成功。 */
  it('确认后才真的删角色，并弹一条成功消息', async () => {
    const remove = vi.spyOn(admin, 'deleteRole').mockResolvedValue()
    const wrapper = await renderRoles(
      ['role:manage'],
      [role({ is_builtin: false, user_count: 0 })],
    )
    mountHosts()
    await wrapper.find('[aria-label="删除角色"]').trigger('click')
    await flushPromises()
    await clickInConfirm('删除')
    expect(remove).toHaveBeenCalledWith('r1')
    expect(document.body.textContent).toContain('角色已删除')
  })

  /** 验证删除路由规则前提示访问权限影响。 */
  it('删规则的确认文案要点明它立刻改变全系统鉴权', async () => {
    const remove = vi.spyOn(admin, 'deleteRouteRule').mockResolvedValue()
    const wrapper = await renderRules(['route_rule:view', 'route_rule:manage'])
    mountHosts()
    await wrapper.find('[aria-label="删除规则"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('更改会影响相关路径的访问权限')
    await clickInConfirm('删除')
    expect(remove).toHaveBeenCalled()
  })
})

/** 角色管理页完整交互流程测试。 */
describe('角色管理页 · 交互', () => {
  /**
   * 挂载角色管理页及全局反馈宿主。
   *
   * @param codes 当前账号持有的权限码列表。
   * @param items 模拟返回的角色列表。
   */
  async function open(codes: string[], items?: RoleSummary[]) {
    const wrapper = await renderRoles(
      codes,
      items ?? [role({ is_builtin: false })],
    )
    mountHosts()
    return wrapper
  }

  /** 验证点击新建按钮打开新建角色表单。 */
  it('点新建打开空的角色表单', async () => {
    const wrapper = await open(['role:manage'])
    await wrapper
      .findAll('button')
      .filter((node) => node.text() === '新建角色')[0]
      ?.trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('新建角色')
  })

  /** 验证点击编辑按钮打开编辑角色表单。 */
  it('点编辑带出这一行的角色', async () => {
    const wrapper = await open(['role:manage'])
    await wrapper.find('[aria-label="编辑角色"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('编辑角色')
  })

  /** 验证保存角色后关闭弹窗、刷新列表并提示成功。 */
  it('保存成功后关掉弹窗、刷新列表并弹消息', async () => {
    vi.spyOn(admin, 'updateRole').mockResolvedValue(role())
    const wrapper = await open(['role:manage'])
    await wrapper.find('[aria-label="编辑角色"]').trigger('click')
    await flushPromises()
    await clickInConfirm('保存')
    expect(admin.listRoles).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain('角色已更新')
  })

  /** 验证点击设置权限按钮打开授权弹窗。 */
  it('设置权限的弹窗按行打开', async () => {
    const wrapper = await open(['role:manage'])
    await wrapper.find('[aria-label="设置权限"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('设置角色权限')
  })

  /** 验证保存角色权限时提交完整权限码列表。 */
  it('设置权限保存后落覆盖式写入', async () => {
    const save = vi.spyOn(admin, 'setRolePermissions').mockResolvedValue(role())
    const wrapper = await open(['role:manage'])
    await wrapper.find('[aria-label="设置权限"]').trigger('click')
    await flushPromises()
    await clickInConfirm('保存')
    expect(save).toHaveBeenCalledWith('r1', ['user:view'])
  })

  /** 验证角色仍有关联账号时阻断删除且不弹出删除确认。 */
  it('名下还有账号时不弹确认，也不发请求', async () => {
    const remove = vi.spyOn(admin, 'deleteRole').mockResolvedValue()
    const wrapper = await open(
      ['role:manage'],
      [role({ is_builtin: false, user_count: 2 })],
    )

    await wrapper.find('[aria-label="删除角色"]').trigger('click')
    await flushPromises()

    expect(remove).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('先将这些账号改派至其他角色')
    expect(document.body.textContent).not.toContain('不可恢复')
  })

  /** 验证删除角色被后端拒绝时提示错误原因。 */
  it('删除被后端拒绝时把原因弹出来', async () => {
    const { BizError } = await import('@/api/client')
    vi.spyOn(admin, 'deleteRole').mockRejectedValue(
      new BizError(40004, '角色仍被引用', 409, 't'),
    )
    const wrapper = await open(
      ['role:manage'],
      [role({ is_builtin: false, user_count: 0 })],
    )
    await wrapper.find('[aria-label="删除角色"]').trigger('click')
    await flushPromises()
    await clickInConfirm('删除')
    expect(document.body.textContent).toContain('角色仍被引用')
  })

  /** 验证角色管理页支持切换表格视图。 */
  it('可以切成表格视图', async () => {
    const wrapper = await open(['user:view'])
    await wrapper.find('[aria-label="表格视图"]').trigger('click')
    expect(wrapper.find('table').exists()).toBe(true)
  })

  /** 验证加载失败后点击重试会重新请求角色列表。 */
  it('取数失败后点重试会再拉一次', async () => {
    const { TransportError } = await import('@/api/client')
    vi.spyOn(admin, 'listRoles').mockRejectedValue(
      new TransportError(0, '无法连接服务器'),
    )
    signIn(['user:view'])
    const wrapper = mount(RolesPage)
    await flushPromises()
    await wrapper
      .findAll('button')
      .filter((node) => node.text() === '重试')[0]
      ?.trigger('click')
    await flushPromises()
    expect(admin.listRoles).toHaveBeenCalledTimes(2)
  })
})

/** 路由规则页交互流程测试。 */
describe('路由规则页 · 交互', () => {
  /**
   * 挂载路由规则页及全局反馈宿主。
   *
   * @param codes 当前账号持有的权限码列表。
   */
  async function open(codes = ['route_rule:view', 'route_rule:manage']) {
    const wrapper = await renderRules(codes)
    mountHosts()
    return wrapper
  }

  /** 验证点击查询会重新拉取路由规则列表。 */
  it('点查询重新拉列表', async () => {
    const wrapper = await open()
    await wrapper
      .findAll('button')
      .filter((node) => node.text() === '查询')[0]
      ?.trigger('click')
    await flushPromises()
    expect(admin.listRouteRules).toHaveBeenCalledTimes(2)
  })

  /** 验证启停规则前需确认影响且取消时不发起更新。 */
  it('启停规则先确认，说清立即对所有请求生效；取消就不发', async () => {
    const update = vi.spyOn(admin, 'updateRouteRule')
    const wrapper = await open()
    await wrapper.find('[aria-label="停用"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain(
      '影响所有匹配该路径和方法的请求',
    )
    useConfirm().resolve(false)
    await flushPromises()
    expect(update).not.toHaveBeenCalled()
  })

  /** 验证搜索框按回车触发规则查询。 */
  it('搜索框回车即查询', async () => {
    const wrapper = await open()
    const search = wrapper.findAll('input')[0]
    await search?.setValue('sessions')
    await search?.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(admin.listRouteRules).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: 'sessions' }),
    )
  })

  /** 验证确认停用后将规则启用状态更新为假并提示结果。 */
  it('停用按钮把 is_enabled 翻过来', async () => {
    const update = vi
      .spyOn(admin, 'updateRouteRule')
      .mockResolvedValue(rule({ is_enabled: false }))
    const wrapper = await open()
    await wrapper.find('[aria-label="停用"]').trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(update).toHaveBeenCalledWith('x1', { is_enabled: false })
    expect(document.body.textContent).toContain('规则已停用')
  })

  /** 验证启停规则失败时提示后端错误原因。 */
  it('启停失败时弹原因', async () => {
    const { BizError } = await import('@/api/client')
    vi.spyOn(admin, 'updateRouteRule').mockRejectedValue(
      new BizError(40110, '内置规则不可改', 403, 't'),
    )
    const wrapper = await open()
    await wrapper.find('[aria-label="停用"]').trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(document.body.textContent).toContain('内置规则不可改')
  })

  /** 验证新增与编辑按钮分别打开对应表单弹窗。 */
  it('点新增打开空表单，点编辑带出这一条', async () => {
    const wrapper = await open()
    await wrapper
      .findAll('button')
      .filter((node) => node.text() === '新增规则')[0]
      ?.trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('新增规则')
    await clickInConfirm('取消')
    await wrapper.find('[aria-label="编辑规则"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('修改规则')
  })

  /** 验证路由规则页支持切换卡片视图。 */
  it('可以切成卡片视图', async () => {
    const wrapper = await open()
    await wrapper.find('[aria-label="卡片视图"]').trigger('click')
    expect(wrapper.find('table').exists()).toBe(false)
  })

  /** 验证加载失败后点击重试会重新拉取规则列表。 */
  it('取数失败后点重试会再拉一次', async () => {
    const { TransportError } = await import('@/api/client')
    vi.spyOn(admin, 'listRouteRules').mockRejectedValue(
      new TransportError(0, '无法连接服务器'),
    )
    signIn(['route_rule:view'])
    const wrapper = mount(RouteRulesPage)
    await flushPromises()
    await wrapper
      .findAll('button')
      .filter((node) => node.text() === '重试')[0]
      ?.trigger('click')
    await flushPromises()
    expect(admin.listRouteRules).toHaveBeenCalledTimes(2)
  })
})

/** 路由规则页卡片视图判定链展示与分页序号测试。 */
describe('路由规则页 · 判定链卡片', () => {
  const CHAIN: RouteRule[] = [
    rule({ id: 'x1', is_builtin: false }),
    rule({
      id: 'x2',
      is_builtin: false,
      is_enabled: false,
      permission_codes: ['user:view'],
      priority: 965,
    }),
  ]

  /**
   * 挂载路由规则页并切换为卡片视图。
   *
   * @param codes 当前账号持有的权限码列表。
   * @param total 模拟返回的规则总数。
   */
  async function renderCards(
    codes = ['route_rule:view', 'route_rule:manage'],
    total = CHAIN.length,
  ) {
    vi.spyOn(admin, 'listRouteRules').mockResolvedValue({
      items: CHAIN,
      page: 1,
      size: 20,
      total,
    })
    signIn(codes)
    const wrapper = mount(RouteRulesPage)
    await flushPromises()
    await wrapper.find('[aria-label="卡片视图"]').trigger('click')
    await flushPromises()
    return wrapper
  }

  /** 验证每条规则渲染独立卡片并标明判定序号。 */
  it('每条规则一张专属卡，判定序写在卡上的 #n 里', async () => {
    const wrapper = await renderCards()
    const cards = wrapper.findAll('.rule-card')
    expect(cards).toHaveLength(CHAIN.length)
    expect(cards.map((card) => card.find('.rule-card__step').text())).toEqual([
      '#1',
      '#2',
    ])
  })

  /** 验证多列卡片布局中每张卡片均显示判定序号。 */
  it('卡片一行铺多张，所以顺序必须由 #n 兜住而不是靠位置', async () => {
    const wrapper = await renderCards()
    expect(wrapper.find('.dt-data-view__grid').classes()).toContain('is-cols-3')
    for (const card of wrapper.findAll('.rule-card')) {
      expect(card.find('.rule-card__step').exists()).toBe(true)
    }
  })

  /** 验证两种视图顶部均显示常驻判定规则说明。 */
  it('顶部常驻说明把判定规则写出来，不靠视觉排布暗示', async () => {
    const wrapper = await renderCards(['route_rule:view'])
    expect(wrapper.text()).toContain('首条匹配规则决定访问权限')
    await wrapper.find('[aria-label="表格视图"]').trigger('click')
    expect(wrapper.text()).toContain('首条匹配规则决定访问权限')
  })

  /** 验证停用规则在卡片上明确展示不参与判定状态与样式。 */
  it('停用的规则在卡上明说被跳过，不是只调淡', async () => {
    const wrapper = await renderCards()
    const off = wrapper.findAll('.rule-card')[1]
    expect(off?.classes()).toContain('rule-card--off')
    expect(off?.text()).toContain('不参与判定')
    expect(off?.text()).toContain('已停用')
    expect(off?.attributes('style')).toContain('--card-bg')
  })

  /** 验证空权限码集合在卡片上显示为「任意登录用户」。 */
  it('空码集在卡片视图里也写成「任意登录用户」', async () => {
    const wrapper = await renderCards(['route_rule:view'])
    expect(wrapper.findAll('.rule-card')[0]?.text()).toContain('任意登录用户')
  })

  /** 验证卡片与表格视图的状态文案一致。 */
  it('两种视图的状态文案逐字相同', async () => {
    const wrapper = await renderCards()
    const card = wrapper.text()
    expect(card).toContain('已启用')
    expect(card).toContain('已停用')
    await wrapper.find('[aria-label="表格视图"]').trigger('click')
    const table = wrapper.text()
    expect(table).toContain('已启用')
    expect(table).toContain('已停用')
  })

  /** 验证卡片视图内确认停用规则会提交状态更新。 */
  it('卡片视图里的停用按钮照样落写入', async () => {
    const update = vi
      .spyOn(admin, 'updateRouteRule')
      .mockResolvedValue(rule({ is_enabled: false }))
    const wrapper = await renderCards()
    await wrapper.find('.rule-card [aria-label="停用"]').trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(update).toHaveBeenCalledWith('x1', { is_enabled: false })
  })

  /** 验证翻页后规则卡片的判定序号保持连续。 */
  it('判定序跨页连续：第二页首张卡是第 21 个被检查', async () => {
    const wrapper = await renderCards(['route_rule:view'], 40)
    await wrapper
      .findAll('button')
      .filter((node) => node.text() === '下一页')[0]
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.find('.rule-card__step').text()).toBe('#21')
  })
})

/** 角色与路由规则页忙碌防重与分页空态测试。 */
describe('角色与路由规则页 · 防重与分页空态', () => {
  /** 验证确认删除角色后在请求在途期间忽略重复点击，完成后恢复操作。 */
  it('删除角色请求在途期间拦截重复触发，完成后释放忙碌锁', async () => {
    const gate: { release: (() => void) | null } = { release: null }
    const remove = vi.spyOn(admin, 'deleteRole').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          gate.release = resolve
        }),
    )
    const wrapper = await renderRoles(
      ['role:manage'],
      [role({ id: 'r1', is_builtin: false, user_count: 0 })],
    )

    await wrapper.find('[aria-label="删除角色"]').trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(remove).toHaveBeenCalledTimes(1)

    await wrapper.find('[aria-label="删除角色"]').trigger('click')
    await flushPromises()
    expect(useConfirm().pending.value).toBeNull()
    expect(remove).toHaveBeenCalledTimes(1)

    gate.release?.()
    await flushPromises()

    await wrapper.find('[aria-label="删除角色"]').trigger('click')
    await flushPromises()
    expect(useConfirm().pending.value).not.toBeNull()
  })

  /** 验证路由规则删除与启停请求在途期间拦截重复操作，完成后释放忙碌锁。 */
  it('路由规则删除与启停请求在途期间拦截重复触发', async () => {
    const deleteGate: { release: (() => void) | null } = { release: null }
    const remove = vi.spyOn(admin, 'deleteRouteRule').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          deleteGate.release = resolve
        }),
    )
    const updateGate: { release: (() => void) | null } = { release: null }
    const update = vi.spyOn(admin, 'updateRouteRule').mockImplementation(
      () =>
        new Promise<RouteRule>((resolve) => {
          updateGate.release = () => resolve(rule({ is_enabled: false }))
        }),
    )
    const wrapper = await renderRules(['route_rule:view', 'route_rule:manage'])

    await wrapper.find('[aria-label="删除规则"]').trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(remove).toHaveBeenCalledTimes(1)

    await wrapper.find('[aria-label="删除规则"]').trigger('click')
    await wrapper.find('[aria-label="停用"]').trigger('click')
    await flushPromises()
    expect(useConfirm().pending.value).toBeNull()
    expect(remove).toHaveBeenCalledTimes(1)
    expect(update).not.toHaveBeenCalled()

    deleteGate.release?.()
    await flushPromises()

    await wrapper.find('[aria-label="停用"]').trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(update).toHaveBeenCalledTimes(1)

    await wrapper.find('[aria-label="停用"]').trigger('click')
    await wrapper.find('[aria-label="删除规则"]').trigger('click')
    await flushPromises()
    expect(useConfirm().pending.value).toBeNull()
    expect(update).toHaveBeenCalledTimes(1)

    updateGate.release?.()
    await flushPromises()
  })

  /** 验证页内筛选使本页为空且仍有其他页数据时提示当前页无匹配并可翻页。 */
  it('本页按方法或来源筛选为空且存在其他页数据时，明确提示当前页无匹配并可翻页', async () => {
    vi.spyOn(admin, 'listRouteRules').mockResolvedValue({
      items: [rule({ id: 'x1', http_method: 'GET', is_builtin: true })],
      page: 1,
      size: 20,
      total: 40,
    })
    signIn(['route_rule:view'])
    const wrapper = mount(RouteRulesPage)
    await flushPromises()

    const selects = wrapper.findAllComponents(DtSelect)
    const methodSelect = selects.find((select) =>
      select.find('[aria-label="按 HTTP 方法筛选"]').exists(),
    )
    const originSelect = selects.find((select) =>
      select.find('[aria-label="按规则来源筛选"]').exists(),
    )
    expect(methodSelect).toBeDefined()
    expect(originSelect).toBeDefined()

    methodSelect?.vm.$emit('update:modelValue', 'POST')
    await flushPromises()
    expect(wrapper.text()).toContain('当前页无匹配规则')
    expect(wrapper.text()).toContain('翻页')
    expect(wrapper.text()).not.toContain('没有匹配的规则')

    methodSelect?.vm.$emit('update:modelValue', '')
    originSelect?.vm.$emit('update:modelValue', 'custom')
    await flushPromises()
    expect(wrapper.text()).toContain('当前页无匹配规则')
    expect(wrapper.text()).toContain('翻页')
  })
})

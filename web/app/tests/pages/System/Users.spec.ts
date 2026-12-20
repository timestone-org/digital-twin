/** @fileoverview 用户管理页的列表与卡片视图渲染、权限控制、写操作刷新及删除二次确认测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'

import { DtConfirmHost, DtToastHost, useConfirm, useToast } from '@dt/ui'

import * as admin from '@/api/admin'
import * as authApi from '@/api/auth'
import { __resetPermissionCatalog } from '@/features/permissions/usePermissionCatalog'
import UsersPage from '@/pages/System/Users/index.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/system/users', query: {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

/**
 * 构造用户列表项测试数据。
 * @param over 需要覆盖的字段。
 */
function listItem(over: Record<string, unknown> = {}) {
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
  } as never
}

/**
 * 构造包含三组权限码的用户详情测试数据。
 * @param over 需要覆盖的字段。
 */
function user(over: Record<string, unknown> = {}) {
  return listItem({
    role_permissions: ['user:view'],
    direct_permissions: [],
    permissions: ['user:view'],
    ...over,
  })
}

/**
 * 以指定权限集合设置当前登录用户状态。
 * @param codes 授予当前用户的权限码列表。
 */
function signIn(codes: string[]): void {
  const auth = useAuthStore()
  auth.user = user({ id: 'me', permissions: codes, role_permissions: codes })
  auth.accessToken = 'token'
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  __resetPermissionCatalog()
  vi.spyOn(authApi, 'fetchPermissionCatalog').mockResolvedValue({
    items: [],
    groups: [],
  })
  vi.spyOn(admin, 'listUsers').mockResolvedValue({
    items: [listItem()],
    page: 1,
    size: 50,
    total: 1,
  })
  vi.spyOn(admin, 'listRoles').mockResolvedValue({
    items: [],
    page: 1,
    size: 200,
    total: 0,
  })
})

enableAutoUnmount(afterEach)

afterEach(() => {
  useToast().clear()
  useConfirm().resolve(false)
  vi.restoreAllMocks()
})

/**
 * 以指定权限登录并挂载用户管理页。
 * @param codes 授予当前用户的权限码列表。
 */
async function render(codes: string[]) {
  signIn(codes)
  const wrapper = mount(UsersPage)
  await flushPromises()
  return wrapper
}

/**
 * 挂载用户管理页以及全局确认与消息反馈宿主。
 * @param codes 授予当前用户的权限码列表。
 */
async function renderWithHosts(codes: string[]) {
  const wrapper = await render(codes)
  mount(DtConfirmHost)
  mount(DtToastHost)
  await flushPromises()
  return wrapper
}

/**
 * 在指定下拉框中选择目标选项。
 * @param wrapper 已挂载的组件包装器。
 * @param index 下拉触发器索引。
 * @param label 目标选项文案。
 */
async function pickInSelect(
  wrapper: ReturnType<typeof mount>,
  index: number,
  label: string,
): Promise<void> {
  await wrapper.findAll('.dt-select__trigger')[index]?.trigger('click')
  await flushPromises()
  const option = [...document.querySelectorAll('.dt-select-menu__item')].find(
    (node) => node.textContent?.trim() === label,
  )
  option?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flushPromises()
}

/**
 * 切换用户列表至卡片视图。
 * @param wrapper 已挂载的组件包装器。
 */
async function toCardView(wrapper: ReturnType<typeof mount>): Promise<void> {
  await wrapper.find('[aria-label="卡片视图"]').trigger('click')
  await flushPromises()
}

/**
 * 点击确认弹窗中包含指定文案的按钮。
 * @param text 目标按钮文案片段。
 */
async function clickInConfirm(text: string): Promise<void> {
  const button = [...document.querySelectorAll('button')].find((node) =>
    node.textContent?.includes(text),
  )
  button?.click()
  await flushPromises()
}

/** 用户管理页基础展示、权限门禁与写操作行为。 */
describe('用户管理页', () => {
  /** 验证用户列表渲染用户名与角色标签。 */
  it('渲染用户行与角色标签', async () => {
    const wrapper = await render(['user:view'])
    expect(wrapper.text()).toContain('alice')
    expect(wrapper.text()).toContain('viewer')
  })

  /** 验证直权列正确展示直权条数。 */
  it('直权列读条数——列表项没有权限码数组，读数组会整页崩', async () => {
    vi.spyOn(admin, 'listUsers').mockResolvedValue({
      items: [listItem({ direct_permission_count: 2 })],
      page: 1,
      size: 50,
      total: 1,
    })
    const wrapper = await render(['user:view'])
    expect(wrapper.text()).toContain('+2')
  })

  /** 验证只读账号隐藏全部写操作入口。 */
  it('只读账号看不到任何写入口', async () => {
    const wrapper = await render(['user:view'])
    expect(wrapper.text()).not.toContain('新建用户')
    expect(wrapper.find('[aria-label="删除"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="改派角色"]').exists()).toBe(false)
  })

  /** 验证仅含用户管理权限时可编辑资料但不可新建用户。 */
  it('只有用户管理权限时可以编辑资料，不能新建带角色的账号', async () => {
    const wrapper = await render(['user:view', 'user:manage'])
    expect(wrapper.text()).not.toContain('新建用户')
    expect(wrapper.find('[aria-label="编辑资料"]').exists()).toBe(true)
  })

  /** 验证持有授权权限时展示改派角色与设置直权入口。 */
  it('持 user:grant 才出现授权入口', async () => {
    const wrapper = await render(['user:view', 'user:grant'])
    expect(wrapper.text()).not.toContain('新建用户')
    expect(wrapper.find('[aria-label="改派角色"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="设置直权"]').exists()).toBe(true)
  })

  /** 验证确认停用用户后重新拉取用户列表。 */
  it('停用后重新拉列表', async () => {
    const setActive = vi
      .spyOn(admin, 'setUserActive')
      .mockResolvedValue(user({ is_active: false }))
    const wrapper = await render(['user:view', 'user:manage'])
    await wrapper.find('[aria-label="停用"]').trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(setActive).toHaveBeenCalledWith('u1', false)
    expect(admin.listUsers).toHaveBeenCalledTimes(2)
  })

  /** 验证点击删除时弹出不可恢复确认框且暂不发请求。 */
  it('删除必须二次确认，且确认框说清楚会发生什么', async () => {
    const remove = vi.spyOn(admin, 'deleteUser').mockResolvedValue()
    const wrapper = await renderWithHosts(['user:view', 'user:delete'])
    await wrapper.find('[aria-label="删除"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('不可恢复')
    expect(remove).not.toHaveBeenCalled()
  })

  /** 验证取消删除确认框时不发送删除请求。 */
  it('取消则不发请求', async () => {
    const remove = vi.spyOn(admin, 'deleteUser').mockResolvedValue()
    const wrapper = await renderWithHosts(['user:view', 'user:delete'])
    await wrapper.find('[aria-label="删除"]').trigger('click')
    await flushPromises()
    await clickInConfirm('取消')
    expect(remove).not.toHaveBeenCalled()
  })

  /** 验证确认删除后发送用户删除请求。 */
  it('确认后才真的删', async () => {
    const remove = vi.spyOn(admin, 'deleteUser').mockResolvedValue()
    const wrapper = await renderWithHosts(['user:view', 'user:delete'])
    await wrapper.find('[aria-label="删除"]').trigger('click')
    await flushPromises()
    await clickInConfirm('删除')
    expect(remove).toHaveBeenCalledWith('u1')
  })

  /** 验证停用成功后展示成功反馈消息。 */
  it('写成功后弹一条消息', async () => {
    vi.spyOn(admin, 'setUserActive').mockResolvedValue(
      user({ is_active: false }),
    )
    const wrapper = await renderWithHosts(['user:view', 'user:manage'])
    await wrapper.find('[aria-label="停用"]').trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(document.body.textContent).toContain('账号已停用')
  })

  /** 验证后端拒绝停用请求时展示错误原因。 */
  it('后端拒绝时把原因显示出来，而不是静默失败', async () => {
    const { BizError } = await import('@/api/client')
    vi.spyOn(admin, 'setUserActive').mockRejectedValue(
      new BizError(40108, '目标账号的权限高于你，无法停用', 403, 't'),
    )
    const wrapper = await renderWithHosts(['user:view', 'user:manage'])
    await wrapper.find('[aria-label="停用"]').trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(document.body.textContent).toContain('目标账号的权限高于你')
  })

  /** 验证无任何账号时展示暂无账号空态。 */
  it('一个账号都没有时，引导去新建', async () => {
    vi.spyOn(admin, 'listUsers').mockResolvedValue({
      items: [],
      page: 1,
      size: 50,
      total: 0,
    })
    const wrapper = await render(['user:view'])
    expect(wrapper.text()).toContain('暂无账号')
  })

  /** 验证筛选无匹配结果时展示无匹配空态而非暂无账号。 */
  it('⚠ 筛出来是空的时候不许说「还没有账号」：那与事实相反', async () => {
    vi.spyOn(admin, 'listUsers').mockResolvedValue({
      items: [],
      page: 1,
      size: 50,
      total: 0,
    })
    const wrapper = await render(['user:view'])

    await wrapper
      .find('input[placeholder="搜索用户名 / 邮箱 / 姓名"]')
      .setValue('zzz')
    await flushPromises()

    expect(wrapper.text()).toContain('没有匹配的账号')
    expect(wrapper.text()).not.toContain('暂无账号')
  })

  /** 验证列表加载失败时展示错误态与重试入口。 */
  it('取数失败时给出错误态与重试入口', async () => {
    const { TransportError } = await import('@/api/client')
    vi.spyOn(admin, 'listUsers').mockRejectedValue(
      new TransportError(0, '无法连接服务器，请检查网络'),
    )
    const wrapper = await render(['user:view'])
    expect(wrapper.text()).toContain('加载失败')
    expect(wrapper.text()).toContain('重试')
  })
})

/** 用户管理页查询、筛选、排序与视图切换行为。 */
describe('用户管理页 · 取数与筛选', () => {
  /** 验证点击查询按钮会重新请求用户列表。 */
  it('点查询重新拉列表', async () => {
    const wrapper = await render(['user:view'])
    await wrapper
      .findAll('button')
      .filter((node) => node.text() === '查询')[0]
      ?.trigger('click')
    await flushPromises()
    expect(admin.listUsers).toHaveBeenCalledTimes(2)
  })

  /** 验证搜索框按回车触发带关键词的查询。 */
  it('搜索框回车即查询，不用再点一次按钮', async () => {
    const wrapper = await render(['user:view'])
    const search = wrapper.findAll('input')[0]
    await search?.setValue('alice')
    await search?.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(admin.listUsers).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: 'alice' }),
    )
  })

  /** 验证清空搜索框时关键词参数为 undefined。 */
  it('清空搜索框时不下发空串——空串会被后端当成一个筛选条件', async () => {
    const wrapper = await render(['user:view'])
    const search = wrapper.findAll('input')[0]
    await search?.setValue('')
    await search?.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(admin.listUsers).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: undefined }),
    )
  })

  /** 验证选择状态筛选会以布尔值立即重查。 */
  it('选状态筛选立刻重查，并把布尔值下发出去', async () => {
    const wrapper = await render(['user:view'])
    await pickInSelect(wrapper, 1, '已停用')
    expect(admin.listUsers).toHaveBeenLastCalledWith(
      expect.objectContaining({ is_active: false }),
    )
  })

  /** 验证选择全部状态时启用状态参数为 undefined。 */
  it('「全部状态」下发 undefined 而不是空串', async () => {
    const wrapper = await render(['user:view'])
    await pickInSelect(wrapper, 1, '已启用')
    await pickInSelect(wrapper, 1, '全部状态')
    expect(admin.listUsers).toHaveBeenLastCalledWith(
      expect.objectContaining({ is_active: undefined }),
    )
  })

  /** 验证选择角色筛选会下发对应角色 ID。 */
  it('选角色筛选把 role_id 下发出去', async () => {
    vi.spyOn(admin, 'listRoles').mockResolvedValue({
      items: [
        {
          id: 'r9',
          name: 'ops',
          description: null,
          is_builtin: false,
          created_at: '',
          updated_at: '',
          permissions: [],
          user_count: 0,
        },
      ],
      page: 1,
      size: 200,
      total: 1,
    })
    const wrapper = await render(['user:view'])
    await pickInSelect(wrapper, 0, 'ops')
    expect(admin.listUsers).toHaveBeenLastCalledWith(
      expect.objectContaining({ role_id: 'r9' }),
    )
  })

  /** 验证加载失败后点击重试会重新请求列表。 */
  it('取数失败后点重试会再拉一次', async () => {
    const { TransportError } = await import('@/api/client')
    vi.spyOn(admin, 'listUsers').mockRejectedValue(
      new TransportError(0, '无法连接服务器'),
    )
    const wrapper = await render(['user:view'])
    await wrapper
      .findAll('button')
      .filter((node) => node.text() === '重试')[0]
      ?.trigger('click')
    await flushPromises()
    expect(admin.listUsers).toHaveBeenCalledTimes(2)
  })

  /** 验证点击表头排序会下发正反排序字段。 */
  it('点表头排序把排序字段下发给后端，不是只排当前页', async () => {
    const wrapper = await render(['user:view'])
    /** 触发账号列表头排序点击。 */
    async function clickSort(): Promise<void> {
      await wrapper
        .findAll('th button')
        .filter((node) => node.text().includes('账号'))[0]
        ?.trigger('click')
      await flushPromises()
    }
    await clickSort()
    expect(admin.listUsers).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: 'username' }),
    )
    await clickSort()
    expect(admin.listUsers).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: '-username' }),
    )
  })

  /** 验证切换至卡片视图后保留当前列表数据。 */
  it('切成卡片视图后同一批数据还在', async () => {
    const wrapper = await render(['user:view'])
    await wrapper.find('[aria-label="卡片视图"]').trigger('click')
    expect(wrapper.find('table').exists()).toBe(false)
    expect(wrapper.text()).toContain('alice')
  })
})

/** 用户管理页弹窗打开、保存与关闭联动。 */
describe('用户管理页 · 弹窗联动', () => {
  /** 验证同时具有管理与授权权限时可打开新建用户弹窗。 */
  it('同时拥有用户管理与授权权限时可打开新建表单', async () => {
    const wrapper = await render(['user:view', 'user:manage', 'user:grant'])
    await wrapper
      .findAll('button')
      .filter((node) => node.text() === '新建用户')[0]
      ?.trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('新建用户')
    const username = document.querySelectorAll('input')[0] as HTMLInputElement
    expect(username.value).toBe('')
  })

  /** 验证编辑资料弹窗回显当前行用户数据。 */
  it('点编辑带出这一行的资料', async () => {
    const wrapper = await render(['user:view', 'user:manage'])
    await wrapper.find('[aria-label="编辑资料"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('编辑资料')
    const values = [...document.querySelectorAll('input')].map(
      (node) => node.value,
    )
    expect(values).toContain('alice@example.com')
  })

  /** 验证资料保存成功后刷新列表并弹出提示。 */
  it('弹窗保存成功后关掉、刷新列表并弹消息', async () => {
    vi.spyOn(admin, 'updateUser').mockResolvedValue(user())
    const wrapper = await renderWithHosts(['user:view', 'user:manage'])
    await wrapper.find('[aria-label="编辑资料"]').trigger('click')
    await flushPromises()
    await clickInConfirm('保存')
    expect(admin.listUsers).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain('资料已更新')
  })

  /** 验证改派角色弹窗按行打开并可取消关闭。 */
  it('改派角色的弹窗按行打开，取消后不再挂着', async () => {
    const wrapper = await render(['user:view', 'user:grant'])
    await wrapper.find('[aria-label="改派角色"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('改派角色')
    await clickInConfirm('取消')
    expect(document.body.textContent).not.toContain('改派角色')
  })

  /** 验证重置密码弹窗按行打开并可取消关闭。 */
  it('重置密码的弹窗同样按行开合', async () => {
    const wrapper = await render(['user:view', 'user:manage'])
    await wrapper.find('[aria-label="重置密码"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('重置密码')
    await clickInConfirm('取消')
    expect(document.body.textContent).not.toContain('重置密码')
  })

  /** 验证设置直权弹窗按行打开。 */
  it('设置直权的弹窗按行打开', async () => {
    vi.spyOn(admin, 'getUser').mockResolvedValue(user())
    const wrapper = await render(['user:view', 'user:grant'])
    await wrapper.find('[aria-label="设置直权"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('设置直权')
  })
})

/** 用户管理页专属卡片视图渲染与操作接线。 */
describe('用户管理页 · 卡片视图', () => {
  /** 验证卡片视图渲染专属用户卡片组件。 */
  it('卡片视图走本页专属的 UserCard，而不是通用卡的字段表', async () => {
    const wrapper = await render(['user:view'])
    await toCardView(wrapper)
    expect(wrapper.find('.user-card').exists()).toBe(true)
    expect(wrapper.find('.dt-data-view__fields').exists()).toBe(false)
  })

  /** 验证卡片展示用户名、姓名、邮箱与角色信息。 */
  it('卡片把身份三档都摊开：用户名、姓名、邮箱各占各的位置', async () => {
    const wrapper = await render(['user:view'])
    await toCardView(wrapper)
    const card = wrapper.get('.user-card')
    expect(card.get('h2').text()).toBe('alice')
    expect(card.text()).toContain('爱丽丝')
    expect(card.text()).toContain('alice@example.com')
    expect(card.text()).toContain('viewer')
  })

  /** 验证表格与卡片视图使用一致的停用文案。 */
  it('停用态在两种视图里说的是同一句话', async () => {
    vi.spyOn(admin, 'listUsers').mockResolvedValue({
      items: [listItem({ is_active: false })],
      page: 1,
      size: 50,
      total: 1,
    })
    const wrapper = await render(['user:view'])
    expect(wrapper.text()).toContain('已停用')
    await toCardView(wrapper)
    expect(wrapper.get('.user-card').text()).toContain('已停用')
  })

  /** 验证停用账号卡片应用底色样式变量。 */
  it('停用的账号整卡下沉，与路由规则页的停用规则同一套变量', async () => {
    vi.spyOn(admin, 'listUsers').mockResolvedValue({
      items: [listItem({ is_active: false })],
      page: 1,
      size: 50,
      total: 1,
    })
    const wrapper = await render(['user:view'])
    await toCardView(wrapper)
    expect(wrapper.get('.user-card').attributes('style')).toContain('--card-bg')
  })

  /** 验证启用账号卡片不覆盖底色样式变量。 */
  it('启用的账号不改卡片底色变量', async () => {
    const wrapper = await render(['user:view'])
    await toCardView(wrapper)
    expect(wrapper.get('.user-card').attributes('style') ?? '').not.toContain(
      '--card-bg',
    )
  })

  /** 验证无直权时两种视图统一显示无。 */
  it('没有直权时两种视图都说「无」，而不是凭空多出一个 +0', async () => {
    const wrapper = await render(['user:view'])
    expect(wrapper.text()).toContain('无')
    expect(wrapper.text()).not.toContain('+0')
    await toCardView(wrapper)
    expect(wrapper.get('.user-card').text()).toContain('无')
    expect(wrapper.get('.user-card').text()).not.toContain('+0')
  })

  /** 验证存在直权时两种视图统一显示 +N。 */
  it('有直权时两种视图都是 +N', async () => {
    vi.spyOn(admin, 'listUsers').mockResolvedValue({
      items: [listItem({ direct_permission_count: 2 })],
      page: 1,
      size: 50,
      total: 1,
    })
    const wrapper = await render(['user:view'])
    expect(wrapper.text()).toContain('+2')
    await toCardView(wrapper)
    expect(wrapper.get('.user-card').text()).toContain('+2')
  })

  /** 验证未登录过的账号在卡片上显示从未登录。 */
  it('从未登录过的账号在卡片上写「从未登录」，不是空格', async () => {
    const wrapper = await render(['user:view'])
    await toCardView(wrapper)
    expect(wrapper.get('.user-card').text()).toContain('从未登录')
  })

  /** 验证未填写姓名的账号在卡片上显示占位文案。 */
  it('没填姓名也占一行，卡片不会因此矮一截', async () => {
    vi.spyOn(admin, 'listUsers').mockResolvedValue({
      items: [listItem({ full_name: null })],
      page: 1,
      size: 50,
      total: 1,
    })
    const wrapper = await render(['user:view'])
    await toCardView(wrapper)
    expect(wrapper.get('.user-card').text()).toContain('未填写姓名')
  })

  /** 验证卡片视图保留全部六个操作入口。 */
  it('六个操作在卡片视图下仍然在，且按 aria-label 找得到', async () => {
    const wrapper = await render([
      'user:view',
      'user:manage',
      'user:grant',
      'user:delete',
    ])
    await toCardView(wrapper)
    const card = wrapper.get('.user-card')
    for (const label of [
      '编辑资料',
      '停用',
      '重置密码',
      '改派角色',
      '设置直权',
      '删除',
    ]) {
      expect(card.find(`[aria-label="${label}"]`).exists()).toBe(true)
    }
  })

  /** 验证卡片上的操作入口正确触发页面对应动作。 */
  it('卡片上的每个入口都接到了页面的动作上——事件名写错时只有这条会红', async () => {
    const setActive = vi
      .spyOn(admin, 'setUserActive')
      .mockResolvedValue(user({ is_active: false }))
    vi.spyOn(admin, 'getUser').mockResolvedValue(user())
    const wrapper = await render(['user:view', 'user:manage', 'user:grant'])
    await toCardView(wrapper)

    await wrapper.get('.user-card [aria-label="停用"]').trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(setActive).toHaveBeenCalledWith('u1', false)

    for (const label of ['编辑资料', '改派角色', '重置密码', '设置直权']) {
      await wrapper.get(`.user-card [aria-label="${label}"]`).trigger('click')
      await flushPromises()
      expect(document.body.textContent).toContain(label)
      await clickInConfirm('取消')
    }
  })

  /** 验证只读账号卡片隐藏操作区与分隔线。 */
  it('只读账号的卡片连那条操作区分隔线都不画', async () => {
    const wrapper = await render(['user:view'])
    await toCardView(wrapper)
    const card = wrapper.get('.user-card')
    expect(card.find('[aria-label="编辑资料"]').exists()).toBe(false)
    expect(card.find('.border-t').exists()).toBe(false)
  })

  /** 验证卡片视图删除操作仍经过二次确认流程。 */
  it('卡片上的删除走的还是同一条二次确认路径', async () => {
    const remove = vi.spyOn(admin, 'deleteUser').mockResolvedValue()
    const wrapper = await renderWithHosts(['user:view', 'user:delete'])
    await toCardView(wrapper)
    await wrapper.get('.user-card [aria-label="删除"]').trigger('click')
    await flushPromises()
    expect(remove).not.toHaveBeenCalled()
    await clickInConfirm('删除')
    expect(remove).toHaveBeenCalledWith('u1')
  })
})

/** 用户停用确认与当前账号行保护行为。 */
describe('用户管理页 · 停用与自己那一行', () => {
  /** 验证停用前需确认且取消后不发送请求。 */
  it('停用先确认；取消就不发请求', async () => {
    const setActive = vi.spyOn(admin, 'setUserActive')
    const wrapper = await renderWithHosts(['user:view', 'user:manage'])
    await wrapper.find('[aria-label="停用"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('无法登录或续期')
    expect(document.body.textContent).toContain('重新登录')
    useConfirm().resolve(false)
    await flushPromises()
    expect(setActive).not.toHaveBeenCalled()
  })

  /** 验证当前登录用户行隐藏停用、改派角色与删除入口。 */
  it('自己那一行不摆停用、改派角色与删除', async () => {
    signIn(['user:view', 'user:manage', 'user:grant', 'user:delete'])
    useAuthStore().user = user({
      permissions: ['user:view', 'user:manage', 'user:grant', 'user:delete'],
    })
    const wrapper = mount(UsersPage)
    await flushPromises()
    expect(wrapper.find('[aria-label="停用"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="改派角色"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="删除"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="编辑资料"]').exists()).toBe(true)
  })
})

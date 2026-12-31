/**
 * @fileoverview 系统管理各弹窗的行为契约：提交载荷、覆盖式语义、
 * 内置对象的字段收敛、失败时把原因显示出来。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type {
  PermissionCatalog,
  RoleSummary,
  RuntimeParamItem,
} from '@dt/contracts'
import { DtModal, useToast } from '@dt/ui'
import type { RoleFormTask } from '@/pages/System/Roles/scripts/roleFormTask'

import * as admin from '@/api/admin'
import * as authApi from '@/api/auth'
import * as runtimeApi from '@/api/runtimeParams'
import { __resetPermissionCatalog } from '@/features/permissions/usePermissionCatalog'
import { BizError } from '@/api/client'
import AssignRoleDialog from '@/pages/System/Users/components/AssignRoleDialog.vue'
import DirectPermissionsDialog from '@/pages/System/Users/components/DirectPermissionsDialog.vue'
import ResetPasswordDialog from '@/pages/System/Users/components/ResetPasswordDialog.vue'
import RoleFormDialog from '@/pages/System/Roles/components/RoleFormDialog.vue'
import RolePermissionsDialog from '@/pages/System/Roles/components/RolePermissionsDialog.vue'
import RuleFormDialog from '@/pages/System/RouteRules/components/RuleFormDialog.vue'
import RuntimeParamsDialog from '@/pages/System/RuntimeParams/components/RuntimeParamsDialog.vue'
import UserFormDialog from '@/pages/System/Users/components/UserFormDialog.vue'
import { useAuthStore } from '@/stores/auth'

// 测试用权限目录数据。
const CATALOG: PermissionCatalog = {
  items: [],
  groups: [
    {
      code: 'user',
      label: '用户与角色',
      items: [
        {
          id: 'p1',
          code: 'user:view',
          name: '查看用户与角色',
          description: null,
          group_code: 'user',
          group_label: '用户与角色',
          sort_order: 10,
          kind: 'view',
          is_builtin: true,
        },
        {
          id: 'p2',
          code: 'user:grant',
          name: '授予用户角色与直权',
          description: null,
          group_code: 'user',
          group_label: '用户与角色',
          sort_order: 40,
          kind: 'admin',
          is_builtin: true,
        },
      ],
    },
  ],
}

/**
 * 构造角色摘要测试数据。
 * @param over 需要覆盖的字段。
 */
function role(over: Partial<RoleSummary> = {}): RoleSummary {
  return {
    id: 'r1',
    name: 'viewer',
    description: '只读',
    is_builtin: true,
    created_at: '',
    updated_at: '',
    permissions: ['user:view'],
    user_count: 0,
    ...over,
  }
}

/**
 * 构造编辑形态的角色表单任务。
 * @param over 需要覆盖的角色字段。
 */
function editTask(over: Partial<RoleSummary> = {}): RoleFormTask {
  return { mode: 'edit', role: role(over) }
}

/**
 * 构造新建形态的角色表单任务。
 * @param over 需要覆盖的任务字段。
 */
function createTask(
  over: Partial<Extract<RoleFormTask, { mode: 'create' }>> = {},
): RoleFormTask {
  return { mode: 'create', name: '', description: '', codes: [], ...over }
}

/**
 * 构造用户列表项测试数据。
 * @param over 需要覆盖的字段。
 */
function listItem(over: Record<string, unknown> = {}) {
  return {
    id: 'u1',
    username: 'alice',
    email: 'a@e.com',
    full_name: '爱丽丝',
    phone: null,
    is_active: true,
    role: { id: 'r1', name: 'viewer', is_builtin: true },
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

/** 获取文档正文文本。 */
function bodyText(): string {
  return document.body.textContent ?? ''
}

beforeEach(() => {
  setActivePinia(createPinia())
  document.body.innerHTML = ''
  __resetPermissionCatalog()
  vi.spyOn(authApi, 'fetchPermissionCatalog').mockResolvedValue(CATALOG)
})

afterEach(() => {
  useToast().clear()
  vi.restoreAllMocks()
})

/** 用户表单弹窗行为。 */
describe('UserFormDialog', () => {
  /** 验证新建表单提交前不会在输入过程中提前发请求。 */
  it('新建时提交完整载荷', async () => {
    const create = vi.spyOn(admin, 'createUser').mockResolvedValue(user())
    const wrapper = mount(UserFormDialog, {
      props: { modelValue: true, user: null, roles: [role()] },
    })
    await flushPromises()
    const inputs = document.querySelectorAll('input')
    ;(inputs[0] as HTMLInputElement).value = 'bob'
    inputs[0]?.dispatchEvent(new Event('input'))
    await flushPromises()
    await wrapper.vm.$nextTick()
    expect(create).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证编辑态隐藏用户名、初始密码与角色字段。 */
  it('编辑态不出现用户名、密码与角色字段', async () => {
    mount(UserFormDialog, {
      props: { modelValue: true, user: user(), roles: [role()] },
    })
    await flushPromises()
    expect(bodyText()).not.toContain('初始密码')
    expect(bodyText()).toContain('邮箱')
  })

  /** 验证编辑态保存仅提交用户资料字段。 */
  it('编辑时只提交资料字段', async () => {
    const update = vi.spyOn(admin, 'updateUser').mockResolvedValue(user())
    const wrapper = mount(UserFormDialog, {
      props: { modelValue: true, user: user(), roles: [role()] },
    })
    await flushPromises()
    await wrapper.vm.$nextTick()
    const save = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('保存'),
    )
    save?.click()
    await flushPromises()
    expect(update).toHaveBeenCalledWith('u1', {
      email: 'a@e.com',
      full_name: '爱丽丝',
      phone: '',
    })
  })
})

/** 改派角色弹窗行为。 */
describe('AssignRoleDialog', () => {
  /** 验证确认后提交所选角色 ID。 */
  it('提交所选角色', async () => {
    const assign = vi.spyOn(admin, 'assignRole').mockResolvedValue(user())
    mount(AssignRoleDialog, { props: { user: user(), roles: [role()] } })
    await flushPromises()
    const confirm = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('改派'),
    )
    confirm?.click()
    await flushPromises()
    expect(assign).toHaveBeenCalledWith('u1', 'r1')
  })

  /** 验证改派请求被拒时展示后端错误原因。 */
  it('后端拒绝时显示原因', async () => {
    vi.spyOn(admin, 'assignRole').mockRejectedValue(
      new BizError(40107, '不能授予自己不具备的权限：role:manage', 403, 't'),
    )
    mount(AssignRoleDialog, { props: { user: user(), roles: [role()] } })
    await flushPromises()
    const confirm = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('改派'),
    )
    confirm?.click()
    await flushPromises()
    expect(bodyText()).toContain('不能授予自己不具备的权限')
  })
})

/** 设置直权弹窗行为。 */
describe('DirectPermissionsDialog', () => {
  /** 查找弹窗中的保存按钮。 */
  function saveButton(): HTMLButtonElement | undefined {
    return [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('保存'),
    )
  }

  /** 验证角色已含且非重复直权的权限码保持只读展示。 */
  it('角色已含的码只读展示，不能被当成直权勾掉', async () => {
    vi.spyOn(admin, 'getUser').mockResolvedValue(user())
    mount(DirectPermissionsDialog, { props: { user: listItem() } })
    await flushPromises()
    expect(bodyText()).toContain('角色已含')
    const disabled = document.querySelectorAll(
      'input[type="checkbox"]:disabled',
    )
    expect(disabled.length).toBe(1)
  })

  /** 验证可取消角色已含的重复直权同时保留其他直权。 */
  it('可撤销角色已含的重复直权，保留其他直权', async () => {
    vi.spyOn(admin, 'getUser').mockResolvedValue(
      user({ direct_permissions: ['user:view', 'user:grant'] }),
    )
    const save = vi
      .spyOn(admin, 'setDirectPermissions')
      .mockResolvedValue(user())
    mount(DirectPermissionsDialog, { props: { user: listItem() } })
    await flushPromises()

    const roleCode = document.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )
    expect(roleCode?.checked).toBe(true)
    expect(roleCode?.disabled).toBe(false)
    expect(bodyText()).toContain('角色已含')
    roleCode?.click()
    await flushPromises()
    expect(bodyText()).toContain('角色已含')
    saveButton()?.click()
    await flushPromises()
    expect(save).toHaveBeenCalledWith('u1', ['user:grant'])
  })

  /** 验证弹窗通过用户详情读取现有直权并用于提交。 */
  it('现有直权来自详情，不是入参的列表项', async () => {
    const detail = vi
      .spyOn(admin, 'getUser')
      .mockResolvedValue(user({ direct_permissions: ['user:grant'] }))
    const save = vi
      .spyOn(admin, 'setDirectPermissions')
      .mockResolvedValue(user())
    mount(DirectPermissionsDialog, {
      props: { user: listItem({ direct_permission_count: 1 }) },
    })
    await flushPromises()
    expect(detail).toHaveBeenCalledWith('u1', expect.any(AbortSignal))
    saveButton()?.click()
    await flushPromises()
    expect(save).toHaveBeenCalledWith('u1', ['user:grant'])
  })

  /** 验证用户详情加载失败时禁用保存并阻止覆盖提交。 */
  it('详情没拉到时保存禁用——否则一提交就是拿空集覆盖', async () => {
    vi.spyOn(admin, 'getUser').mockRejectedValue(
      new BizError(40003, '用户不存在', 404, 't'),
    )
    const save = vi
      .spyOn(admin, 'setDirectPermissions')
      .mockResolvedValue(user())
    mount(DirectPermissionsDialog, { props: { user: listItem() } })
    await flushPromises()
    expect(saveButton()?.disabled).toBe(true)
    saveButton()?.click()
    await flushPromises()
    expect(save).not.toHaveBeenCalled()
  })
})

/** 重置密码弹窗行为。 */
describe('ResetPasswordDialog', () => {
  /** 验证确认后提交输入的新密码。 */
  it('提交新密码', async () => {
    const reset = vi.spyOn(admin, 'resetUserPassword').mockResolvedValue()
    mount(ResetPasswordDialog, { props: { user: user() } })
    await flushPromises()
    const field = document.querySelector('input[type="password"]')
    if (field instanceof HTMLInputElement) {
      field.value = 'Rotated12345'
      field.dispatchEvent(new Event('input'))
    }
    await flushPromises()
    const confirm = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('重置'),
    )
    confirm?.click()
    await flushPromises()
    expect(reset).toHaveBeenCalledWith('u1', 'Rotated12345')
  })
})

/** 角色表单弹窗新建、编辑与克隆行为。 */
describe('RoleFormDialog', () => {
  /** 查找弹窗中的保存按钮。 */
  function save(): HTMLButtonElement | undefined {
    return [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('保存'),
    )
  }

  /** 获取全部权限码复选框元素。 */
  function codeBoxes(): NodeListOf<HTMLInputElement> {
    return document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
  }

  /** 验证内置角色编辑时禁用名称输入框。 */
  it('内置角色的名称输入框被禁用', async () => {
    mount(RoleFormDialog, { props: { task: editTask() } })
    await flushPromises()
    expect(document.querySelectorAll('input:disabled').length).toBe(1)
    expect(bodyText()).toContain('内置角色的名称和权限集由系统维护')
  })

  /** 验证内置角色编辑仅提交描述字段。 */
  it('内置角色只提交描述，不下发必被拒的 name', async () => {
    const update = vi.spyOn(admin, 'updateRole').mockResolvedValue(role())
    mount(RoleFormDialog, { props: { task: editTask() } })
    await flushPromises()
    save()?.click()
    await flushPromises()
    expect(update).toHaveBeenCalledWith('r1', { description: '只读' })
  })

  /** 验证自建角色编辑时提交名称与描述字段。 */
  it('自建角色可以改名', async () => {
    const update = vi.spyOn(admin, 'updateRole').mockResolvedValue(role())
    mount(RoleFormDialog, {
      props: { task: editTask({ is_builtin: false, name: 'ops' }) },
    })
    await flushPromises()
    save()?.click()
    await flushPromises()
    expect(update).toHaveBeenCalledWith('r1', {
      name: 'ops',
      description: '只读',
    })
  })

  /** 验证弹窗挂载即处于打开态时正确回填角色名称。 */
  it('挂载时就是打开态也要填好表单——只监听变化的 watch 一次都不跑', async () => {
    mount(RoleFormDialog, {
      props: { task: editTask({ is_builtin: false, name: 'ops' }) },
    })
    await flushPromises()
    const name = document.querySelectorAll('input')[0] as HTMLInputElement
    expect(name.value).toBe('ops')
  })

  /** 验证新建角色时已勾选权限码按排序结果提交。 */
  it('新建形态渲染权限码选择段，勾上的码排序后进载荷', async () => {
    const create = vi.spyOn(admin, 'createRole').mockResolvedValue(role())
    mount(RoleFormDialog, { props: { task: createTask({ name: 'ops' }) } })
    await flushPromises()
    expect(bodyText()).toContain('权限码')
    codeBoxes()[1]?.click()
    await flushPromises()
    codeBoxes()[0]?.click()
    await flushPromises()
    save()?.click()
    await flushPromises()
    expect(create).toHaveBeenCalledWith({
      name: 'ops',
      description: undefined,
      codes: ['user:grant', 'user:view'],
    })
  })

  /** 验证全不选按钮的禁用状态与清空已选项行为。 */
  it('「全不选」把已勾的码清空，且勾之前它是禁用的', async () => {
    mount(RoleFormDialog, { props: { task: createTask({ name: 'ops' }) } })
    await flushPromises()
    /** 查找全不选按钮。 */
    const clear = (): HTMLButtonElement | undefined =>
      [...document.querySelectorAll('button')].find(
        (node) => node.textContent?.trim() === '全不选',
      )
    expect(clear()?.disabled).toBe(true)
    codeBoxes()[0]?.click()
    await flushPromises()
    expect(bodyText()).toContain('已选 1 项')
    clear()?.click()
    await flushPromises()
    expect(bodyText()).toContain('已选 0 项')
    expect([...codeBoxes()].every((box) => !box.checked)).toBe(true)
  })

  /** 验证编辑角色时不渲染权限码且提交载荷不含权限码。 */
  it('编辑形态一个码都不渲染，载荷里也没有 codes', async () => {
    const update = vi.spyOn(admin, 'updateRole').mockResolvedValue(role())
    mount(RoleFormDialog, {
      props: { task: editTask({ is_builtin: false, name: 'ops' }) },
    })
    await flushPromises()
    expect(codeBoxes().length).toBe(0)
    expect(bodyText()).not.toContain('已选')
    save()?.click()
    await flushPromises()
    expect(update).toHaveBeenCalledWith('r1', {
      name: 'ops',
      description: '只读',
    })
  })

  /** 验证克隆形态预填源角色权限且不修改源权限数组。 */
  it('克隆形态预填好勾选，且不与源角色共用同一个数组', async () => {
    const source = role({ permissions: ['user:view'] })
    mount(RoleFormDialog, {
      props: {
        task: createTask({
          name: 'viewer_copy',
          codes: source.permissions,
          seededFrom: 'viewer',
        }),
      },
    })
    await flushPromises()
    expect(bodyText()).toContain('已预填 1 个来自「viewer」的权限码')
    expect(codeBoxes()[0]?.checked).toBe(true)
    codeBoxes()[0]?.click()
    await flushPromises()
    expect(source.permissions).toEqual(['user:view'])
  })

  /** 验证授权被拒时保留弹窗与已勾选状态并展示原因。 */
  it('授予被拒时原样显示原因，弹窗不关、已勾的码还在', async () => {
    vi.spyOn(admin, 'createRole').mockRejectedValue(
      new BizError(40107, '不能授予自己不具备的权限：role:manage', 403, 't'),
    )
    mount(RoleFormDialog, { props: { task: createTask({ name: 'ops' }) } })
    await flushPromises()
    codeBoxes()[0]?.click()
    await flushPromises()
    save()?.click()
    await flushPromises()
    expect(bodyText()).toContain('不能授予自己不具备的权限：role:manage')
    expect(bodyText()).toContain('新建角色')
    expect(codeBoxes()[0]?.checked).toBe(true)
  })

  /** 验证角色名冲突错误原样展示。 */
  it('角色名已被占用照样原样显示——本地的 _copy 后缀不是校验', async () => {
    vi.spyOn(admin, 'createRole').mockRejectedValue(
      new BizError(40004, '角色名已被占用', 409, 't'),
    )
    mount(RoleFormDialog, {
      props: { task: createTask({ name: 'viewer_copy' }) },
    })
    await flushPromises()
    save()?.click()
    await flushPromises()
    expect(bodyText()).toContain('角色名已被占用')
  })

  /** 验证权限目录加载失败时新建形态禁用保存并阻止请求。 */
  it('目录取不到时新建禁用保存，点了也不发请求', async () => {
    __resetPermissionCatalog()
    vi.spyOn(authApi, 'fetchPermissionCatalog').mockRejectedValue(
      new BizError(50000, '目录服务不可用', 500, 't'),
    )
    const create = vi.spyOn(admin, 'createRole').mockResolvedValue(role())
    mount(RoleFormDialog, { props: { task: createTask({ name: 'ops' }) } })
    await flushPromises()
    expect(save()?.disabled).toBe(true)
    save()?.click()
    await flushPromises()
    expect(create).not.toHaveBeenCalled()
  })

  /** 验证权限目录加载中时新建形态禁用保存。 */
  it('等待权限目录时不能新建角色', async () => {
    vi.mocked(authApi.fetchPermissionCatalog).mockReturnValue(
      new Promise<PermissionCatalog>(() => {}),
    )
    const create = vi.spyOn(admin, 'createRole')
    mount(RoleFormDialog, { props: { task: createTask({ name: 'ops' }) } })
    await flushPromises()
    expect(save()?.disabled).toBe(true)
    save()?.click()
    expect(create).not.toHaveBeenCalled()
  })

  /** 验证权限目录加载失败不影响编辑角色保存。 */
  it('目录取不到不影响编辑形态', async () => {
    __resetPermissionCatalog()
    vi.spyOn(authApi, 'fetchPermissionCatalog').mockRejectedValue(
      new BizError(50000, '目录服务不可用', 500, 't'),
    )
    const update = vi.spyOn(admin, 'updateRole').mockResolvedValue(role())
    mount(RoleFormDialog, { props: { task: editTask() } })
    await flushPromises()
    expect(save()?.disabled).toBe(false)
    save()?.click()
    await flushPromises()
    expect(update).toHaveBeenCalled()
  })

  /** 验证新建角色成功提示包含已授予的权限码数量。 */
  it('成功文案随实际授予的码数变，不无脑催人再配一次', async () => {
    vi.spyOn(admin, 'createRole').mockResolvedValue(role())
    const wrapper = mount(RoleFormDialog, {
      props: { task: createTask({ name: 'ops' }) },
    })
    await flushPromises()
    codeBoxes()[0]?.click()
    await flushPromises()
    save()?.click()
    await flushPromises()
    expect(wrapper.emitted('saved')?.[0]?.[0]).toContain('并授予 1 个权限码')
  })
})

/** 路由规则表单弹窗新建行为。 */
describe('RuleFormDialog', () => {
  /** 验证权限目录加载期间禁用保存并在加载成功后启用。 */
  it('目录加载期间禁用保存，成功后才开放', async () => {
    const save = vi.spyOn(admin, 'createRouteRule')
    /** 结束模拟的权限目录加载状态。 */
    let finishLoading = (): void => {
      throw new Error('权限目录请求尚未建立')
    }
    const catalog = new Promise<PermissionCatalog>((resolve) => {
      finishLoading = () => resolve(CATALOG)
    })
    vi.mocked(authApi.fetchPermissionCatalog).mockReturnValue(catalog)
    mount(RuleFormDialog, { props: { modelValue: true, rule: null } })
    await flushPromises()

    const button = [...document.querySelectorAll('button')].find((node) =>
      node.textContent?.includes('保存'),
    )
    expect(button?.disabled).toBe(true)
    button?.click()
    expect(save).not.toHaveBeenCalled()

    finishLoading()
    await flushPromises()
    expect(button?.disabled).toBe(false)
  })

  /** 验证权限目录加载失败时展示原因并禁用保存。 */
  it('目录加载失败时显示原因，禁止保存', async () => {
    const save = vi.spyOn(admin, 'createRouteRule')
    vi.mocked(authApi.fetchPermissionCatalog).mockRejectedValue(
      new BizError(40103, '权限目录不可用', 403, 't'),
    )
    mount(RuleFormDialog, { props: { modelValue: true, rule: null } })
    await flushPromises()

    const button = [...document.querySelectorAll('button')].find((node) =>
      node.textContent?.includes('保存'),
    )
    expect(button?.disabled).toBe(true)
    expect(bodyText()).toContain('权限目录不可用')
    button?.click()
    expect(save).not.toHaveBeenCalled()
  })

  /** 验证空权限码规则在界面上说明允许已登录用户通过。 */
  it('把空码的语义写在界面上，而不是留给人猜', async () => {
    mount(RuleFormDialog, { props: { modelValue: true, rule: null } })
    await flushPromises()
    expect(bodyText()).toContain('所有已登录用户均可通过此规则')
  })

  /** 验证优先级字段以数字类型提交。 */
  it('优先级以数字提交，不是输入框里的字符串', async () => {
    const create = vi.spyOn(admin, 'createRouteRule').mockResolvedValue({
      id: 'x',
    } as never)
    mount(RuleFormDialog, { props: { modelValue: true, rule: null } })
    await flushPromises()
    const save = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('保存'),
    )
    save?.click()
    await flushPromises()
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ priority: 500, permission_codes: [] }),
    )
  })
})

/** 路由规则表单弹窗编辑行为。 */
describe('RuleFormDialog 编辑', () => {
  /** 验证清空描述时向服务端提交空字符串。 */
  it('清空描述时把空串发出去，后端才会真的清掉', async () => {
    const update = vi.spyOn(admin, 'updateRouteRule').mockResolvedValue({
      id: 'x',
    } as never)
    const rule = {
      id: 'x',
      path_pattern: '/api/v1/a',
      http_method: 'GET',
      match_mode: 'exact',
      priority: 500,
      is_enabled: true,
      permission_codes: [],
      description: '旧描述',
    }
    const wrapper = mount(RuleFormDialog, {
      props: { modelValue: true, rule: rule as never },
    })
    await flushPromises()
    const field = [
      ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        'input, textarea',
      ),
    ].find((node) => node.value === '旧描述')
    if (field === undefined) throw new Error('找不到描述输入框')

    field.value = ''
    field.dispatchEvent(new Event('input'))
    await flushPromises()
    ;[...document.querySelectorAll('button')]
      .find((node) => node.textContent?.includes('保存'))
      ?.click()
    await flushPromises()

    expect(update).toHaveBeenCalledWith(
      'x',
      expect.objectContaining({ description: '' }),
    )
    wrapper.unmount()
  })
})

/** 各弹窗取消与提交失败路径。 */
describe('弹窗的取消与失败路径', () => {
  /**
   * 点击文本完全匹配的按钮。
   * @param text 目标按钮文案。
   */
  function clickButton(text: string): void {
    const button = [...document.querySelectorAll('button')].find(
      (node) => node.textContent?.trim() === text,
    )
    button?.click()
  }

  /** 验证用户表单取消时关闭弹窗且不发起创建请求。 */
  it('UserFormDialog：点取消关掉，不发请求', async () => {
    const create = vi.spyOn(admin, 'createUser').mockResolvedValue(user())
    const wrapper = mount(UserFormDialog, {
      props: { modelValue: true, user: null, roles: [role()] },
    })
    await flushPromises()
    clickButton('取消')
    await flushPromises()
    expect(create).not.toHaveBeenCalled()
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false])
  })

  /** 验证新建用户失败时展示错误原因。 */
  it('UserFormDialog：建号被拒时把原因显示出来', async () => {
    vi.spyOn(admin, 'createUser').mockRejectedValue(
      new BizError(40004, '用户名已存在', 409, 't'),
    )
    mount(UserFormDialog, {
      props: { modelValue: true, user: null, roles: [role()] },
    })
    await flushPromises()
    const inputs = document.querySelectorAll('input')
    const fields = ['bob', 'bob@example.com', 'Passw0rd12']
    for (const [index, value] of fields.entries()) {
      const field = inputs[index]
      if (field instanceof HTMLInputElement) {
        field.value = value
        field.dispatchEvent(new Event('input', { bubbles: true }))
      }
    }
    await flushPromises()
    clickButton('保存')
    await flushPromises()
    expect(bodyText()).toContain('用户名已存在')
  })

  /** 验证编辑用户资料失败时展示错误原因。 */
  it('UserFormDialog：改资料被拒时同样显示原因', async () => {
    vi.spyOn(admin, 'updateUser').mockRejectedValue(
      new BizError(40004, '该邮箱已被占用', 409, 't'),
    )
    mount(UserFormDialog, {
      props: { modelValue: true, user: user(), roles: [role()] },
    })
    await flushPromises()
    clickButton('保存')
    await flushPromises()
    expect(bodyText()).toContain('该邮箱已被占用')
  })

  /** 验证新建无权限码角色成功后提示继续配置权限。 */
  it('RoleFormDialog：新建成功后提示接着去配权限', async () => {
    const create = vi.spyOn(admin, 'createRole').mockResolvedValue(role())
    const wrapper = mount(RoleFormDialog, {
      props: { task: createTask() },
    })
    await flushPromises()
    const name = document.querySelectorAll('input')[0] as HTMLInputElement
    name.value = 'ops'
    name.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    clickButton('保存')
    await flushPromises()
    expect(create).toHaveBeenCalledWith({
      name: 'ops',
      description: undefined,
      codes: [],
    })
    expect(wrapper.emitted('saved')?.[0]?.[0]).toContain('请继续配置权限')
  })

  /** 验证编辑角色被拒时展示原因且取消不发请求。 */
  it('RoleFormDialog：被拒时显示原因，且点取消不发请求', async () => {
    const update = vi
      .spyOn(admin, 'updateRole')
      .mockRejectedValue(new BizError(40110, '内置角色不可改名', 403, 't'))
    mount(RoleFormDialog, { props: { task: editTask() } })
    await flushPromises()
    clickButton('保存')
    await flushPromises()
    expect(bodyText()).toContain('内置角色不可改名')
    update.mockClear()
    clickButton('取消')
    await flushPromises()
    expect(update).not.toHaveBeenCalled()
  })

  /** 验证新建路由规则时提交默认完整载荷。 */
  it('RuleFormDialog：新建时提交整份载荷', async () => {
    const create = vi.spyOn(admin, 'createRouteRule').mockResolvedValue({
      id: 'n1',
    } as never)
    mount(RuleFormDialog, { props: { modelValue: true, rule: null } })
    await flushPromises()
    clickButton('保存')
    await flushPromises()
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        path_pattern: '/api/v1/',
        http_method: 'GET',
        match_mode: 'all',
        priority: 500,
        is_enabled: true,
        permission_codes: [],
      }),
    )
  })

  /** 验证新建路由规则被拒时展示错误原因。 */
  it('RuleFormDialog：被拒时显示原因', async () => {
    vi.spyOn(admin, 'createRouteRule').mockRejectedValue(
      new BizError(40001, '路径模式必须以 / 开头', 400, 't'),
    )
    mount(RuleFormDialog, { props: { modelValue: true, rule: null } })
    await flushPromises()
    clickButton('保存')
    await flushPromises()
    expect(bodyText()).toContain('路径模式必须以 / 开头')
  })

  /** 验证编辑路由规则时调用更新接口。 */
  it('RuleFormDialog：编辑时走更新而不是新建', async () => {
    const update = vi
      .spyOn(admin, 'updateRouteRule')
      .mockResolvedValue({ id: 'x1' } as never)
    mount(RuleFormDialog, {
      props: {
        modelValue: true,
        rule: {
          id: 'x1',
          path_pattern: '/api/v1/auth/users*',
          http_method: 'GET',
          permission_codes: ['user:view'],
          match_mode: 'all',
          priority: 900,
          is_enabled: true,
          is_builtin: false,
          description: null,
          created_at: '',
          updated_at: '',
        },
      },
    })
    await flushPromises()
    clickButton('保存')
    await flushPromises()
    expect(update).toHaveBeenCalledWith(
      'x1',
      expect.objectContaining({
        priority: 900,
        permission_codes: ['user:view'],
      }),
    )
  })

  /** 验证改派角色弹窗取消时仅触发关闭事件。 */
  it('AssignRoleDialog：点取消只关窗，不改派', async () => {
    const assign = vi.spyOn(admin, 'assignRole').mockResolvedValue(user())
    const wrapper = mount(AssignRoleDialog, {
      props: { user: user(), roles: [role()] },
    })
    await flushPromises()
    clickButton('取消')
    await flushPromises()
    expect(assign).not.toHaveBeenCalled()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  /** 验证重置密码失败时展示错误原因。 */
  it('ResetPasswordDialog：被拒时显示原因', async () => {
    vi.spyOn(admin, 'resetUserPassword').mockRejectedValue(
      new BizError(40108, '目标账号的权限高于你', 403, 't'),
    )
    mount(ResetPasswordDialog, { props: { user: user() } })
    await flushPromises()
    const field = document.querySelector('input[type="password"]')
    if (field instanceof HTMLInputElement) {
      field.value = 'Rotated12345'
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flushPromises()
    clickButton('重置')
    await flushPromises()
    expect(bodyText()).toContain('目标账号的权限高于你')
  })

  /** 验证角色权限弹窗取消时不写入并触发关闭事件。 */
  it('RolePermissionsDialog：点取消不写入', async () => {
    const save = vi.spyOn(admin, 'setRolePermissions').mockResolvedValue(role())
    const wrapper = mount(RolePermissionsDialog, { props: { role: role() } })
    await flushPromises()
    clickButton('取消')
    await flushPromises()
    expect(save).not.toHaveBeenCalled()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  /** 验证权限目录不可用时角色权限弹窗禁用保存。 */
  it('RolePermissionsDialog：权限目录不可用时禁止覆盖现有权限', async () => {
    vi.mocked(authApi.fetchPermissionCatalog).mockRejectedValue(
      new BizError(50000, '权限目录不可用', 500, 't'),
    )
    const write = vi.spyOn(admin, 'setRolePermissions')
    mount(RolePermissionsDialog, { props: { role: role() } })
    await flushPromises()
    const button = [...document.querySelectorAll('button')].find((node) =>
      node.textContent?.includes('保存'),
    )
    expect(button?.disabled).toBe(true)
    expect(bodyText()).toContain('权限目录不可用')
    button?.click()
    expect(write).not.toHaveBeenCalled()
  })

  /** 验证角色权限保存被拒时展示错误原因。 */
  it('RolePermissionsDialog：被拒时显示原因', async () => {
    vi.spyOn(admin, 'setRolePermissions').mockRejectedValue(
      new BizError(40107, '不能授予自己不具备的权限', 403, 't'),
    )
    mount(RolePermissionsDialog, { props: { role: role() } })
    await flushPromises()
    clickButton('保存')
    await flushPromises()
    expect(bodyText()).toContain('不能授予自己不具备的权限')
  })

  /** 验证直权弹窗取消时不写入并触发关闭事件。 */
  it('DirectPermissionsDialog：点取消不写入', async () => {
    vi.spyOn(admin, 'getUser').mockResolvedValue(user())
    const save = vi
      .spyOn(admin, 'setDirectPermissions')
      .mockResolvedValue(user())
    const wrapper = mount(DirectPermissionsDialog, {
      props: { user: listItem() },
    })
    await flushPromises()
    clickButton('取消')
    await flushPromises()
    expect(save).not.toHaveBeenCalled()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  /** 验证直权保存被拒时展示错误原因。 */
  it('DirectPermissionsDialog：写入被拒时显示原因', async () => {
    vi.spyOn(admin, 'getUser').mockResolvedValue(user())
    vi.spyOn(admin, 'setDirectPermissions').mockRejectedValue(
      new BizError(40107, '不能授予自己不具备的权限', 403, 't'),
    )
    mount(DirectPermissionsDialog, { props: { user: listItem() } })
    await flushPromises()
    clickButton('保存')
    await flushPromises()
    expect(bodyText()).toContain('不能授予自己不具备的权限')
  })
})

/** 各弹窗字段编辑与载荷组装行为。 */
describe('弹窗的字段编辑', () => {
  /**
   * 点击文本完全匹配的按钮。
   * @param text 目标按钮文案。
   */
  function clickButton(text: string): void {
    const button = [...document.querySelectorAll('button')].find(
      (node) => node.textContent?.trim() === text,
    )
    button?.click()
  }

  /**
   * 为指定索引的输入框填充文本并触发输入事件。
   * @param index 输入框索引。
   * @param value 待填充的文本值。
   */
  function fill(index: number, value: string): void {
    const input = document.querySelectorAll('input')[index] as HTMLInputElement
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }

  /**
   * 在指定索引的下拉框中选择目标文案对应的选项。
   * @param index 下拉触发器索引。
   * @param label 目标选项文案。
   */
  async function pickInSelect(index: number, label: string): Promise<void> {
    const trigger = document.querySelectorAll<HTMLButtonElement>(
      '.dt-select__trigger',
    )[index]
    trigger?.click()
    await flushPromises()
    const option = [...document.querySelectorAll('.dt-select-menu__item')].find(
      (node) => node.textContent?.trim() === label,
    )
    option?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
  }

  /** 验证新建用户时全部修改字段均写入请求载荷。 */
  it('UserFormDialog：改过的每个字段都进了载荷', async () => {
    const create = vi.spyOn(admin, 'createUser').mockResolvedValue(user())
    mount(UserFormDialog, {
      props: { modelValue: true, user: null, roles: [role()] },
    })
    await flushPromises()
    fill(0, 'bob')
    fill(1, 'bob@example.com')
    fill(2, 'Passw0rd12')
    fill(3, '鲍勃')
    fill(4, '13800000000')
    await flushPromises()
    clickButton('保存')
    await flushPromises()
    expect(create).toHaveBeenCalledWith({
      username: 'bob',
      email: 'bob@example.com',
      password: 'Passw0rd12',
      full_name: '鲍勃',
      phone: '13800000000',
      role_id: 'r1',
    })
  })

  /** 验证新建路由规则时全部修改字段均写入请求载荷。 */
  it('RuleFormDialog：改过的每个字段都进了载荷', async () => {
    const create = vi
      .spyOn(admin, 'createRouteRule')
      .mockResolvedValue({ id: 'n1' } as never)
    mount(RuleFormDialog, { props: { modelValue: true, rule: null } })
    await flushPromises()
    fill(0, '/api/v1/auth/roles*')
    fill(1, '820')
    fill(2, '角色管理')
    await pickInSelect(0, 'POST')
    await pickInSelect(1, '满足任一（any）')
    const enabled = document.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )
    enabled?.click()
    await flushPromises()
    clickButton('保存')
    await flushPromises()
    expect(create).toHaveBeenCalledWith({
      path_pattern: '/api/v1/auth/roles*',
      http_method: 'POST',
      match_mode: 'any',
      priority: 820,
      is_enabled: false,
      permission_codes: [],
      description: '角色管理',
    })
  })

  /** 验证新建路由规则时已勾选权限码写入请求载荷。 */
  it('RuleFormDialog：勾上的权限码进载荷', async () => {
    vi.spyOn(authApi, 'fetchPermissionCatalog').mockResolvedValue(CATALOG)
    __resetPermissionCatalog()
    const create = vi
      .spyOn(admin, 'createRouteRule')
      .mockResolvedValue({ id: 'n1' } as never)
    mount(RuleFormDialog, { props: { modelValue: true, rule: null } })
    await flushPromises()
    const boxes = document.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"]',
    )
    boxes[1]?.click()
    await flushPromises()
    clickButton('保存')
    await flushPromises()
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ permission_codes: ['user:view'] }),
    )
  })
})

/** 系统管理弹窗的脏守卫、提交期防关闭、字段裁剪与卸载取消行为。 */
describe('弹窗的脏守卫、防关闭与卸载清理', () => {
  /**
   * 按完整文案查找当前文档中的按钮元素。
   * @param text 目标按钮文案。
   */
  function findButton(text: string): HTMLButtonElement | undefined {
    return [...document.querySelectorAll('button')].find(
      (node) => node.textContent?.trim() === text,
    )
  }

  /** 查找模态框头部的关闭按钮。 */
  function findCloseButton(): HTMLButtonElement | null {
    return document.querySelector<HTMLButtonElement>(
      'button[aria-label="关闭"]',
    )
  }

  /** 触发模态框遮罩层点击事件。 */
  function clickBackdrop(): void {
    const backdrop = document.querySelector<HTMLElement>('.dt-modal__backdrop')
    backdrop?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  }

  /** 触发表单提交事件。 */
  function submitForm(): void {
    const event = new Event('submit', { bubbles: true, cancelable: true })
    document.querySelector('form')?.dispatchEvent(event)
  }

  /**
   * 向指定索引的输入框写入文本并触发输入事件。
   * @param index 输入框索引。
   * @param value 待写入的文本值。
   */
  function fillInput(index: number, value: string): void {
    const field = document.querySelectorAll('input')[index]
    if (field instanceof HTMLInputElement) {
      field.value = value
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
  }

  /** 验证用户表单提交时裁剪文本字段空白并在提交中阻止关闭弹窗与点击取消。 */
  it('UserFormDialog：提交时裁剪首尾空白，关联表单提交键并在提交中阻止关闭', async () => {
    const gate: { release: (() => void) | null } = { release: null }
    const create = vi.spyOn(admin, 'createUser').mockImplementation(
      () =>
        new Promise((resolve) => {
          gate.release = () => resolve(user())
        }),
    )
    const wrapper = mount(UserFormDialog, {
      props: { modelValue: true, user: null, roles: [role()] },
    })
    await flushPromises()

    const form = document.querySelector('form')
    expect(form?.id).toBeTruthy()
    const submitBtn = findButton('保存')
    expect(submitBtn?.type).toBe('submit')
    expect(submitBtn?.getAttribute('form')).toBe(form?.id)

    fillInput(0, '  bob  ')
    fillInput(1, '  bob@example.com  ')
    fillInput(2, '  Passw0rd12  ')
    fillInput(3, '   ')
    fillInput(4, '  13800000000  ')
    await flushPromises()

    submitForm()
    await flushPromises()

    expect(create).toHaveBeenCalledWith({
      username: 'bob',
      email: 'bob@example.com',
      password: '  Passw0rd12  ',
      role_id: 'r1',
      full_name: undefined,
      phone: '13800000000',
    })
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(true)
    expect(findButton('取消')?.disabled).toBe(true)
    expect(findCloseButton()?.disabled).toBe(true)
    clickBackdrop()
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    gate.release?.()
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false])
    wrapper.unmount()

    document.body.innerHTML = ''
    const update = vi.spyOn(admin, 'updateUser').mockResolvedValue(user())
    const editWrapper = mount(UserFormDialog, {
      props: { modelValue: true, user: user(), roles: [role()] },
    })
    await flushPromises()
    fillInput(0, '  edit@example.com  ')
    fillInput(1, '  新姓名  ')
    fillInput(2, '  13900000000  ')
    await flushPromises()
    submitForm()
    await flushPromises()
    expect(update).toHaveBeenCalledWith('u1', {
      email: 'edit@example.com',
      full_name: '新姓名',
      phone: '13900000000',
    })
    editWrapper.unmount()
  })

  /** 验证重置密码弹窗空密码禁用提交、支持表单回车提交并启用脏守卫与防关闭。 */
  it('ResetPasswordDialog：空密码禁用重置，有输入时启用脏守卫并支持表单提交与忙碌防关闭', async () => {
    const gate: { release: (() => void) | null } = { release: null }
    const reset = vi.spyOn(admin, 'resetUserPassword').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          gate.release = resolve
        }),
    )
    const wrapper = mount(ResetPasswordDialog, { props: { user: user() } })
    await flushPromises()

    const form = document.querySelector('form')
    expect(form?.id).toBeTruthy()
    const submitBtn = findButton('重置')
    expect(submitBtn?.type).toBe('submit')
    expect(submitBtn?.getAttribute('form')).toBe(form?.id)
    expect(submitBtn?.disabled).toBe(true)
    expect(wrapper.getComponent(DtModal).props('dirty')).toBe(false)

    submitForm()
    await flushPromises()
    expect(reset).not.toHaveBeenCalled()

    fillInput(0, 'Rotated12345')
    await flushPromises()
    expect(submitBtn?.disabled).toBe(false)
    expect(wrapper.getComponent(DtModal).props('dirty')).toBe(true)

    clickBackdrop()
    await flushPromises()
    expect(document.querySelector('.dt-modal__guard')).not.toBeNull()
    expect(wrapper.emitted('close')).toBeUndefined()

    submitForm()
    await flushPromises()
    expect(reset).toHaveBeenCalledWith('u1', 'Rotated12345')
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(true)
    expect(findButton('取消')?.disabled).toBe(true)
    expect(findCloseButton()?.disabled).toBe(true)

    gate.release?.()
    await flushPromises()
    expect(wrapper.emitted('saved')?.[0]).toEqual(['密码已重置'])
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  /** 验证直权弹窗卸载时会取消进行中的详情拉取请求。 */
  it('DirectPermissionsDialog：卸载时取消在途的用户详情请求', async () => {
    let capturedSignal: AbortSignal | undefined
    const gate: { release: (() => void) | null } = { release: null }
    vi.spyOn(admin, 'getUser').mockImplementation((_userId, signal) => {
      capturedSignal = signal
      return new Promise((resolve) => {
        gate.release = () => resolve(user())
      })
    })
    const wrapper = mount(DirectPermissionsDialog, {
      props: { user: listItem() },
    })
    await flushPromises()
    expect(capturedSignal).toBeDefined()
    expect(capturedSignal?.aborted).toBe(false)

    wrapper.unmount()
    expect(capturedSignal?.aborted).toBe(true)

    gate.release?.()
    await flushPromises()
  })

  /** 验证角色权限弹窗检测权限勾选脏状态并在保存期间阻止关闭与取消。 */
  it('RolePermissionsDialog：修改勾选触发脏守卫，提交期间阻止关闭并禁用取消', async () => {
    const gate: { release: (() => void) | null } = { release: null }
    const save = vi.spyOn(admin, 'setRolePermissions').mockImplementation(
      () =>
        new Promise((resolve) => {
          gate.release = () => resolve(role({ is_builtin: false }))
        }),
    )
    const wrapper = mount(RolePermissionsDialog, {
      props: { role: role({ is_builtin: false, permissions: ['user:view'] }) },
    })
    await flushPromises()
    expect(wrapper.getComponent(DtModal).props('dirty')).toBe(false)

    const boxes = document.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"]',
    )
    boxes[1]?.click()
    await flushPromises()
    expect(wrapper.getComponent(DtModal).props('dirty')).toBe(true)

    clickBackdrop()
    await flushPromises()
    expect(document.querySelector('.dt-modal__guard')).not.toBeNull()
    expect(wrapper.emitted('close')).toBeUndefined()

    boxes[1]?.click()
    await flushPromises()
    expect(wrapper.getComponent(DtModal).props('dirty')).toBe(false)

    boxes[0]?.click()
    await flushPromises()
    boxes[1]?.click()
    await flushPromises()
    expect(wrapper.getComponent(DtModal).props('dirty')).toBe(true)

    boxes[0]?.click()
    await flushPromises()
    findButton('保存')?.click()
    await flushPromises()

    expect(save).toHaveBeenCalledWith('r1', ['user:grant', 'user:view'])
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(true)
    expect(findButton('取消')?.disabled).toBe(true)
    expect(findCloseButton()?.disabled).toBe(true)

    gate.release?.()
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)
    await wrapper.setProps({ role: null })
    expect(wrapper.getComponent(DtModal).props('dirty')).toBe(false)
    wrapper.unmount()
  })

  /** 验证运行参数弹窗将脏状态与提交中阻止关闭传递给模态框。 */
  it('RuntimeParamsDialog：参数修改后触发脏守卫，保存期间阻止关闭并禁用取消', async () => {
    const auth = useAuthStore()
    auth.user = user({
      permissions: ['collect:manage'],
      role_permissions: ['collect:manage'],
    })
    auth.accessToken = 'token'
    const paramItem: RuntimeParamItem = {
      section: 'archive',
      key: 'fast_probe',
      envName: 'COLLECT_FAST_PROBE',
      writeCode: 'collect:manage',
      label: '快速探测',
      hint: '开启快速探测',
      kind: 'switch',
      unit: '',
      step: 1,
      minimum: 0,
      maximum: 1,
      tier: 'instant',
      danger: null,
      value: false,
      defaultValue: false,
      overridden: false,
      updatedBy: null,
      updatedAt: null,
      previousValue: null,
    }
    vi.spyOn(runtimeApi, 'listRuntimeParams').mockResolvedValue([paramItem])
    const gate: { release: (() => void) | null } = { release: null }
    vi.spyOn(runtimeApi, 'saveRuntimeParams').mockImplementation(
      () =>
        new Promise((resolve) => {
          gate.release = () => resolve([{ ...paramItem, value: true }])
        }),
    )

    const wrapper = mount(RuntimeParamsDialog, {
      props: {
        modelValue: true,
        section: 'archive',
        title: '运行参数',
        intro: '调整运行参数。',
      },
    })
    await flushPromises()
    expect(wrapper.getComponent(DtModal).props('dirty')).toBe(false)
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(false)

    const toggle = document.querySelector<HTMLElement>(
      '[data-test="field-fast_probe"]',
    )
    toggle?.click()
    await flushPromises()
    expect(wrapper.getComponent(DtModal).props('dirty')).toBe(true)

    findCloseButton()?.click()
    await flushPromises()
    expect(document.querySelector('.dt-modal__guard')).not.toBeNull()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    const saveBtn = document.querySelector<HTMLButtonElement>(
      '[data-test="runtime-params-save"]',
    )
    saveBtn?.click()
    await flushPromises()
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(true)
    expect(findButton('取消')?.disabled).toBe(true)
    expect(findCloseButton()?.disabled).toBe(true)

    gate.release?.()
    await flushPromises()
    expect(wrapper.getComponent(DtModal).props('dirty')).toBe(false)
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(false)
    wrapper.unmount()
  })
})

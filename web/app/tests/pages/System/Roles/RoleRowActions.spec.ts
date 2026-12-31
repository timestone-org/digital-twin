/** @fileoverview 角色行操作按钮在不同角色类型与权限下的可见性和事件透传测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DtIconButton } from '@dt/ui'
import { mount } from '@vue/test-utils'
import type { RoleSummary } from '@dt/contracts'

import * as admin from '@/api/admin'
import RoleRowActions from '@/pages/System/Roles/components/RoleRowActions.vue'
import { useAuthStore } from '@/stores/auth'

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
 * 设置当前登录账号的权限码集合。
 *
 * @param codes 账号持有的权限码列表。
 */
function signIn(codes: string[]): void {
  const auth = useAuthStore()
  auth.user = { permissions: codes, role: { name: 'admin' } } as never
  auth.accessToken = 'token'
}

/**
 * 按指定权限码与角色字段挂载角色行操作组件。
 *
 * @param codes 当前账号持有的权限码列表。
 * @param over 需要覆盖的角色字段。
 */
function render(codes: string[], over: Partial<RoleSummary> = {}) {
  signIn(codes)
  return mount(RoleRowActions, { props: { role: role(over) } })
}

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 角色行操作组件测试。 */
describe('RoleRowActions', () => {
  /** 验证内置角色仅提供只读权限入口且隐藏删除入口。 */
  it('内置角色给的是只读入口，且没有删除', () => {
    const wrapper = render(['user:view', 'role:manage'])
    expect(wrapper.find('[aria-label="查看权限"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="设置权限"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="删除角色"]').exists()).toBe(false)
  })

  /** 验证自定义角色展示全部四个操作入口。 */
  it('自定义角色四个入口齐全', () => {
    const wrapper = render(['user:view', 'role:manage'], { is_builtin: false })
    for (const label of [
      '设置权限',
      '以此为模板新建角色',
      '编辑角色',
      '删除角色',
    ]) {
      expect(wrapper.find(`[aria-label="${label}"]`).exists()).toBe(true)
    }
  })

  /** 验证内置角色支持以模板新建角色入口。 */
  it('内置角色也能克隆——它正是不可改时的出路', () => {
    const wrapper = render(['role:manage'])
    expect(wrapper.find('[aria-label="以此为模板新建角色"]').exists()).toBe(
      true,
    )
  })

  /** 验证只读账号仅可见权限入口且隐藏写操作按钮。 */
  it('只读账号仍看得到权限入口，写入口一个都不进 DOM', () => {
    const wrapper = render(['user:view'], { is_builtin: false })
    expect(wrapper.find('[aria-label="设置权限"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="以此为模板新建角色"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[aria-label="编辑角色"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="删除角色"]').exists()).toBe(false)
  })

  /** 验证点击四个操作按钮仅派发事件而不发起请求。 */
  it('四颗钮只抛事件，一个请求都不发', async () => {
    const calls = [
      vi.spyOn(admin, 'updateRole'),
      vi.spyOn(admin, 'deleteRole'),
      vi.spyOn(admin, 'setRolePermissions'),
      vi.spyOn(admin, 'createRole'),
    ]
    const wrapper = render(['role:manage'], { is_builtin: false })
    const pairs = [
      ['设置权限', 'codes'],
      ['以此为模板新建角色', 'clone'],
      ['编辑角色', 'edit'],
      ['删除角色', 'remove'],
    ] as const
    for (const [label, event] of pairs) {
      await wrapper.find(`[aria-label="${label}"]`).trigger('click')
      expect(wrapper.emitted(event)?.[0]?.[0]).toMatchObject({ id: 'r1' })
    }
    for (const call of calls) expect(call).not.toHaveBeenCalled()
  })

  /** 验证内置角色的查看权限按钮提示说明只读原因。 */
  it('内置角色的权限入口在提示里说清它为什么只读', () => {
    const wrapper = render(['user:view'])
    const control = wrapper
      .findAllComponents(DtIconButton)
      .find((item) => item.props('label') === '查看权限')
    expect(control?.props('tooltip')).toBe('查看权限（内置角色由系统维护）')
  })
})

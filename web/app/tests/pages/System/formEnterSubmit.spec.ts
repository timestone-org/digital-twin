/** @fileoverview 用户表单弹窗：表单关联页脚提交键支持回车提交且防重提交，新建默认选中权限最少角色。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

import * as admin from '@/api/admin'
import UserFormDialog from '@/pages/System/Users/components/UserFormDialog.vue'

beforeEach(() => {
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 用户表单弹窗回车提交行为。 */
describe('UserFormDialog 的回车提交', () => {
  /** 验证表单内含提交按钮且提交仅发起一次请求。 */
  it('表单内有提交键，提交只发一次请求', async () => {
    const create = vi
      .spyOn(admin, 'createUser')
      .mockResolvedValue({ id: 'u1' } as never)
    mount(UserFormDialog, {
      props: { modelValue: true, user: null, roles: [] },
      attachTo: document.body,
    })
    await flushPromises()
    const form = document.querySelector('form')
    expect(form?.id).toBeTruthy()
    expect(
      document.querySelector(`button[type="submit"][form="${form?.id}"]`),
    ).not.toBeNull()
    form?.dispatchEvent(new Event('submit', { cancelable: true }))
    form?.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
    expect(create).toHaveBeenCalledTimes(1)
  })
})

/** 用户表单弹窗新建时的默认角色选择。 */
describe('UserFormDialog 的默认角色', () => {
  /** 验证未切换角色直接提交时默认选中权限最少的角色。 */
  it('新建时不动角色就存，落在权限最少的那个上而不是列表第一个', async () => {
    const create = vi
      .spyOn(admin, 'createUser')
      .mockResolvedValue({ id: 'u1' } as never)
    /**
     * 构造角色测试数据。
     * @param id 角色 ID。
     * @param name 角色名称。
     * @param permissions 角色包含的权限码列表。
     */
    const role = (id: string, name: string, permissions: string[]) => ({
      id,
      name,
      description: null,
      is_builtin: true,
      created_at: '',
      updated_at: '',
      permissions,
      user_count: 0,
    })
    mount(UserFormDialog, {
      props: {
        modelValue: true,
        user: null,
        roles: [
          role('r-admin', 'admin', ['user:grant', 'role:manage', 'user:view']),
          role('r-viewer', 'viewer', ['user:view']),
        ],
      },
      attachTo: document.body,
    })
    await flushPromises()
    document.querySelector('form')?.dispatchEvent(new Event('submit'))
    await flushPromises()
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ role_id: 'r-viewer' }),
    )
  })
})

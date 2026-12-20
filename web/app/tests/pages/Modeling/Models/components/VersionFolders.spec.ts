/**
 * @fileoverview 模型版本文件夹管理：筛选浏览、新建/重命名、错误重试、分页与移动模型版本。
 */
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DtModal, DtPagination } from '@dt/ui'
import {
  PERMISSION_CODES,
  type AuthUser,
  type ModelingVersionSummary,
} from '@dt/contracts'

import { TransportError } from '@/api/client'
import * as modeling from '@/api/modeling'
import VersionFolders from '@/pages/Modeling/Models/components/VersionFolders.vue'
import { useAuthStore } from '@/stores/auth'

// 测试用的模型版本文件夹示例
const FOLDER_A = {
  id: 'vf-1',
  name: '冷站预测',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

// 测试用的模型版本摘要示例
const VERSION: ModelingVersionSummary = {
  id: 'ver-1',
  pipeline_id: 'p-1',
  run_id: 'run-1',
  version: 1,
  name: '冷机模型 v1',
  algo: 'lightgbm',
  task: 'regression',
  is_servable: true,
  serving_channel: 'json',
  unservable_reason: null,
  feature_keys: [],
  target_key: 'y',
  created_by_name: 'Admin',
  created_at: '2026-01-01T00:00:00Z',
  folder_id: null,
}

// 具备发布权限的测试管理员账户
const ADMIN_USER: AuthUser = {
  id: 'u-1',
  username: 'admin',
  email: 'admin@example.com',
  full_name: 'Admin',
  avatar_url: null,
  phone: null,
  is_active: true,
  last_login_at: null,
  role: { id: 'r-1', name: 'admin', description: null, is_builtin: true },
  role_permissions: [],
  direct_permissions: [],
  permissions: [PERMISSION_CODES.modelingPublish],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

beforeEach(() => {
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().user = ADMIN_USER
})

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 按精确文案查找组件内的按钮。
 * @param wrapper 组件包装器
 * @param text 目标按钮文案
 */
function findButton(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('button').find((b) => b.text().trim() === text)
}

/** 校验模型版本文件夹浏览、维护与移动版本流程。 */
describe('VersionFolders', () => {
  /** 校验文件夹筛选、翻页、新建、重命名与保存失败处理。 */
  it('浏览、按文件夹与未归类/全部筛选、新建及重命名文件夹并处理保存失败', async () => {
    vi.spyOn(modeling, 'listModelingVersionFolders').mockResolvedValue({
      items: [FOLDER_A],
      page: 1,
      size: 12,
      total: 20,
    })
    const saveSpy = vi
      .spyOn(modeling, 'saveModelingVersionFolder')
      .mockRejectedValueOnce(new TransportError(409, '重名冲突'))
      .mockResolvedValueOnce({ ...FOLDER_A, name: '冷站预测新' })

    const wrapper = mount(VersionFolders, {
      props: {
        folderId: 'vf-1',
        folderLabel: '冷站预测',
        version: null,
        isDisabled: false,
      },
      global: { stubs: { Teleport: true } },
    })

    await wrapper.get('button[aria-label="模型文件夹"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('冷站预测')
    expect(wrapper.get('button[aria-label="模型文件夹"]').classes()).toContain(
      'dt-btn--soft',
    )

    wrapper.getComponent(DtPagination).vm.$emit('update:page', 2)
    await flushPromises()

    await findButton(wrapper, '新建文件夹')?.trigger('click')
    await wrapper.get('input[aria-label="文件夹名称"]').setValue('新目录')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('重名冲突')
    await findButton(wrapper, '返回列表')?.trigger('click')

    await findButton(wrapper, '重命名文件夹')?.trigger('click')
    await wrapper.get('input[aria-label="文件夹名称"]').setValue('冷站预测新')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(saveSpy).toHaveBeenCalledTimes(2)
    expect(wrapper.emitted('filter')?.[0]).toEqual(['vf-1', '冷站预测新'])

    await findButton(wrapper, '冷站预测')?.trigger('click')
    await wrapper.get('button[aria-label="模型文件夹"]').trigger('click')
    await flushPromises()
    await findButton(wrapper, '全部模型')?.trigger('click')
    expect(wrapper.emitted('filter')?.slice(1)).toEqual([
      ['vf-1', '冷站预测'],
      [undefined, '全部模型'],
    ])
    wrapper.unmount()
  })

  /** 校验移动版本进出文件夹时的错误重试与弹窗关闭行为。 */
  it('移动模型版本进出文件夹，覆盖加载失败重试、移动失败与弹窗关闭', async () => {
    const listSpy = vi
      .spyOn(modeling, 'listModelingVersionFolders')
      .mockRejectedValueOnce(new TransportError(500, '读取目录失败'))
      .mockResolvedValueOnce({
        items: [FOLDER_A],
        page: 1,
        size: 12,
        total: 1,
      })
    const updateSpy = vi
      .spyOn(modeling, 'updateModelingVersion')
      .mockRejectedValueOnce(new TransportError(500, '移动失败'))
      .mockResolvedValueOnce(VERSION as never)
      .mockResolvedValueOnce(VERSION as never)

    const wrapper = mount(VersionFolders, {
      props: {
        folderId: undefined,
        folderLabel: '全部模型',
        version: null,
        isDisabled: false,
      },
      global: { stubs: { Teleport: true } },
    })
    await wrapper.setProps({ version: VERSION })
    await flushPromises()
    expect(wrapper.text()).toContain('读取目录失败')
    await findButton(wrapper, '重试')?.trigger('click')
    await flushPromises()
    expect(listSpy).toHaveBeenCalledTimes(2)

    await findButton(wrapper, '冷站预测')?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('移动失败')

    await findButton(wrapper, '冷站预测')?.trigger('click')
    await flushPromises()
    await findButton(wrapper, '移出文件夹')?.trigger('click')
    await flushPromises()

    expect(updateSpy).toHaveBeenCalledTimes(3)
    expect(wrapper.emitted('moved')).toHaveLength(2)
    wrapper.getComponent(DtModal).vm.$emit('update:modelValue', false)
    expect((wrapper.emitted('closeMove') ?? []).length).toBeGreaterThanOrEqual(
      3,
    )
    wrapper.unmount()
  })
})

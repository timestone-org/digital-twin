/**
 * @fileoverview 预测工作室创建工作流弹窗：目标切换、高级批次拉取/重试、创建并编辑/绑定与异常提示。
 */
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DtModal, DtSelect } from '@dt/ui'
import { PERMISSION_CODES, type AuthUser, type Room } from '@dt/contracts'

import { TransportError } from '@/api/client'
import * as hvac from '@/api/hvac'
import WorkflowCreateDialog from '@/pages/Hvac/PredictionStudio/components/WorkflowCreateDialog.vue'
import * as studioWorkflows from '@/pages/Hvac/PredictionStudio/scripts/studioWorkflows'
import { useAuthStore } from '@/stores/auth'

// 测试用房间夹具
const ROOM: Room = {
  id: 'room-1',
  name: '1号空调房',
  workshop: { id: 'ws-1', name: '东车间' },
  ac_unit_count: 2,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

// 测试用管理员账号夹具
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
  permissions: [
    PERMISSION_CODES.acManage,
    PERMISSION_CODES.modelingRun,
    PERMISSION_CODES.modelingPublish,
  ],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

beforeEach(() => {
  setActivePinia(createPinia())
  useAuthStore().user = ADMIN_USER
})

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 在已挂载组件中按按钮文案查找按钮。
 * @param wrapper 组件包装器
 * @param text 目标按钮文案
 */
function findButton(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('button').find((b) => b.text().trim() === text)
}

/** 创建工作流弹窗交互与异常处理测试。 */
describe('WorkflowCreateDialog', () => {
  /** 验证展开训练参数时拉取批次并支持重试、切换目标与关闭弹窗。 */
  it('展开训练参数拉取批次并支持失败重试、切换预测目标与关闭', async () => {
    const batchSpy = vi
      .spyOn(hvac, 'getStartupBatches')
      .mockRejectedValueOnce(new TransportError(500, '批次接口失败'))
      .mockResolvedValue({
        items: [
          {
            id: 'b-1',
            status: 'ready',
            episode_count: 12,
            window_start: '2026-01-01T00:00:00Z',
            window_end: '2026-01-10T00:00:00Z',
          },
        ],
      } as never)

    const wrapper = mount(WorkflowCreateDialog, {
      props: { room: ROOM },
      global: { stubs: { Teleport: true } },
    })

    await findButton(wrapper, '调整训练参数')?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('批次接口失败')

    await findButton(wrapper, '重试')?.trigger('click')
    await flushPromises()
    expect(batchSpy).toHaveBeenCalledTimes(2)
    wrapper.getComponent(DtSelect).vm.$emit('update:modelValue', 'b-1')

    const shutdownBatchSpy = vi
      .spyOn(hvac, 'getShutdownBatches')
      .mockResolvedValue({
        items: [
          {
            id: 'sb-1',
            status: 'ready',
            episode_count: 8,
            window_start: '2026-01-01T00:00:00Z',
            window_end: '2026-01-10T00:00:00Z',
          },
        ],
      } as never)
    const radios = wrapper.findAll('input[type="radio"]')
    await radios[1]?.setValue(true)
    await flushPromises()
    expect(shutdownBatchSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.getComponent(DtSelect).props('label')).toBe('关机事件批次')
    await radios[0]?.setValue(true)
    await flushPromises()

    await findButton(wrapper, '取消')?.trigger('click')
    wrapper.getComponent(DtModal).vm.$emit('update:modelValue', false)
    expect(wrapper.emitted('close')).toHaveLength(2)
    wrapper.unmount()
  })

  /** 验证创建并编辑、创建并绑定及提交失败时的报错提示。 */
  it('支持创建并编辑、创建并绑定与提交失败报错提示', async () => {
    const createSpy = vi
      .spyOn(studioWorkflows, 'createStudioWorkflow')
      .mockRejectedValueOnce(new TransportError(400, '模板不可用'))
      .mockResolvedValueOnce({ id: 'wf-edit' } as never)
      .mockResolvedValueOnce({ id: 'wf-train' } as never)

    const w1 = mount(WorkflowCreateDialog, {
      props: { room: ROOM },
      global: { stubs: { Teleport: true } },
    })
    await findButton(w1, '创建并编辑')?.trigger('click')
    await flushPromises()
    expect(w1.text()).toContain('模板不可用')

    await w1.get('input[type="text"]').setValue('自定义流')
    await findButton(w1, '创建并编辑')?.trigger('click')
    await flushPromises()
    expect(w1.emitted('created')).toEqual([['wf-edit']])
    await findButton(w1, '选择预测配置')?.trigger('click')
    expect(w1.emitted('trained')).toEqual([['wf-edit']])
    w1.unmount()

    const w2 = mount(WorkflowCreateDialog, {
      props: { room: ROOM },
      global: { stubs: { Teleport: true } },
    })
    await findButton(w2, '创建并绑定')?.trigger('click')
    await flushPromises()
    expect(w2.emitted('trained')).toEqual([['wf-train']])
    expect(createSpy).toHaveBeenCalledTimes(3)
    w2.unmount()
  })
})

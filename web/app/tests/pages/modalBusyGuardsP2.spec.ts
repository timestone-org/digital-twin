/**
 * @fileoverview 验证 RecordFormDialog 回车防重提交以及写操作在途期间模态框不可被误关。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { DatasetColumn, DatasetRecordWrite, UserBase } from '@dt/contracts'
import { DtModal } from '@dt/ui'

import * as adminApi from '@/api/admin'
import * as datasetApi from '@/api/dataset'
import RecordFormDialog from '@/pages/Dataset/TableDetail/components/RecordFormDialog.vue'
import ResetPasswordDialog from '@/pages/System/Users/components/ResetPasswordDialog.vue'

// 测试用数据台账列定义
const SAMPLE_COLUMN: DatasetColumn = {
  id: 'c1',
  table_id: 't1',
  key: 'note',
  name: '备注',
  unit: null,
  decimals: null,
  data_type: 'string',
  source: 'manual',
  agg: 'last',
  node_key: null,
  formula: null,
  formula_deps: null,
  order_index: 0,
  is_required: false,
  default_value: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

// 测试用用户信息夹具
const SAMPLE_USER: UserBase = {
  id: 'u1',
  username: 'alice',
  full_name: 'Alice',
  avatar_url: null,
  email: 'alice@example.com',
  phone: '',
  is_active: true,
  last_login_at: null,
  role: { id: 'r1', name: 'viewer', description: null, is_builtin: true },
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

// 测试用数据台账写入结果夹具
const SAMPLE_WRITE: DatasetRecordWrite = {
  record: {
    row_id: 'rec-1',
    ts: '2026-01-01T00:00:00Z',
    values: { note: '正常' },
    overrides: null,
    samples: null,
    computed: {},
    compute_error: null,
    source: 'manual',
    created_by_name: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
  has_stale_downstream: false,
}

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** 验证写操作请求进行中的防重复提交与防关闭守卫。 */
describe('写操作在途防重复提交与防关闭守卫', () => {
  /** 验证记录表单弹窗提交期间忽略重复提交并禁止关闭。 */
  it('RecordFormDialog 在途期间忽略重复 submit 并阻止关闭弹窗', async () => {
    const gate: { release: (() => void) | null } = { release: null }
    const createSpy = vi
      .spyOn(datasetApi, 'createDatasetRecord')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            gate.release = () => resolve(SAMPLE_WRITE)
          }),
      )

    const wrapper = mount(RecordFormDialog, {
      props: {
        modelValue: true,
        tableId: 't1',
        columns: [SAMPLE_COLUMN],
        record: null,
      },
      attachTo: document.body,
    })
    await flushPromises()

    const textInput = document.body.querySelector<HTMLInputElement>(
      'input:not([type="datetime-local"])',
    )
    expect(textInput).not.toBeNull()
    if (textInput !== null) {
      textInput.value = '正常'
      textInput.dispatchEvent(new Event('input'))
    }
    await flushPromises()

    const form = document.body.querySelector('form')
    expect(form).not.toBeNull()
    form?.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    )
    form?.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    )
    await flushPromises()
    expect(createSpy).toHaveBeenCalledTimes(1)

    const modal = wrapper.getComponent(DtModal)
    expect(modal.props('closeOnBackdrop')).toBe(false)
    modal.vm.$emit('update:modelValue', false)
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    const cancelBtn = [...document.body.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === '取消',
    )
    expect(cancelBtn?.disabled).toBe(true)

    gate.release?.()
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
    wrapper.unmount()
  })

  /** 验证重置密码弹窗提交期间忽略关闭事件并禁用取消按钮。 */
  it('ResetPasswordDialog 在途期间忽略关闭事件且禁用取消按钮', async () => {
    const gate: { release: (() => void) | null } = { release: null }
    const resetSpy = vi.spyOn(adminApi, 'resetUserPassword').mockImplementation(
      () =>
        new Promise((resolve) => {
          gate.release = () => resolve(undefined)
        }),
    )

    const wrapper = mount(ResetPasswordDialog, {
      props: { user: SAMPLE_USER },
      attachTo: document.body,
    })
    await flushPromises()

    const pwdInput = document.body.querySelector<HTMLInputElement>(
      'input[type="password"]',
    )
    if (pwdInput !== null) {
      pwdInput.value = 'NewPass1234'
      pwdInput.dispatchEvent(new Event('input'))
    }
    await flushPromises()

    const submitBtn = [...document.body.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === '重置',
    )
    submitBtn?.click()
    await flushPromises()
    expect(resetSpy).toHaveBeenCalledTimes(1)

    const modal = wrapper.getComponent(DtModal)
    expect(modal.props('closeOnBackdrop')).toBe(false)
    modal.vm.$emit('update:modelValue', false)
    await flushPromises()
    expect(wrapper.emitted('close')).toBeUndefined()

    const cancelBtn = [...document.body.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === '取消',
    )
    expect(cancelBtn?.disabled).toBe(true)

    gate.release?.()
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })
})

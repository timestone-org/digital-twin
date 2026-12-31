/** @fileoverview 训练历史：已发布的那次不再给「发布版本」，不论版本列表翻没翻到它。 */
import type { ModelingRunSummary } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, expect, it, vi } from 'vitest'

import InstanceHistory from '@/pages/Modeling/Instance/components/InstanceHistory.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  RouterLink: { template: '<a><slot /></a>' },
}))

const STAMP = '2026-10-27T00:00:00.000Z' // 测试固定时间戳

/**
 * 构造训练运行记录测试数据。
 * @param over 需要覆盖的运行记录字段
 */
function run(over: Partial<ModelingRunSummary> = {}): ModelingRunSummary {
  return {
    id: 'r1',
    pipeline_id: 'i1',
    status: 'succeeded',
    trigger: 'manual',
    started_at: STAMP,
    finished_at: STAMP,
    duration_ms: 10,
    row_count: 1,
    is_source_truncated: false,
    is_keeping_frames: false,
    error_text: null,
    created_by_name: null,
    created_at: STAMP,
    ...over,
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  const auth = useAuthStore()
  const permissions = [
    PERMISSION_CODES.modelingView,
    PERMISSION_CODES.modelingPublish,
  ]
  auth.user = {
    username: 'u',
    permissions,
    role_permissions: permissions,
    direct_permissions: [],
    role: { name: 'r', description: '' },
  } as never
  auth.accessToken = 'token'
})

/**
 * 挂载训练历史组件并返回全部「发布版本」按钮。
 * @param runs 待展示的训练运行记录列表
 */
function publishButtons(runs: ModelingRunSummary[]) {
  const wrapper = mount(InstanceHistory, {
    props: {
      id: 'i1',
      runs,
      versions: [],
      totals: { runs: runs.length, versions: 30 },
      busy: false,
    },
  })
  return wrapper.findAll('button').filter((b) => b.text() === '发布版本')
}

/** 校验已关联发布版本的运行记录不再显示发布按钮。 */
it('运行记录上带着已发布版本时不再给发布', () => {
  expect(publishButtons([run({ published_version_id: 'v-old' })])).toHaveLength(
    0,
  )
})

/** 校验未发布的成功运行记录仍显示发布按钮。 */
it('还没发布的成功运行照常给发布', () => {
  expect(publishButtons([run({ published_version_id: null })])).toHaveLength(1)
})

/** 校验训练记录与模型版本表格采用定宽卡片布局与贴右操作列。 */
it('训练记录与模型版本均采用定宽圆角卡片表与贴右操作列', () => {
  const wrapper = mount(InstanceHistory, {
    props: {
      id: 'i1',
      runs: [run({ published_version_id: null })],
      versions: [
        {
          id: 'v1',
          pipeline_id: 'i1',
          run_id: 'r1',
          version: 1,
          name: '能耗模型',
          algo: 'ridge',
          task: 'regression',
          is_servable: true,
          serving_channel: 'json',
          unservable_reason: null,
          feature_keys: ['x'],
          target_key: 'y',
          created_by_name: null,
          created_at: STAMP,
        },
      ],
      totals: { runs: 1, versions: 1 },
      busy: false,
    },
  })
  const tables = wrapper.findAll('table.dt-table')
  expect(tables).toHaveLength(2)
  for (const table of tables) {
    expect(table.classes()).toContain('is-fixed')
    expect(table.findAll('thead th').at(-1)?.classes()).toContain(
      'is-sticky-end',
    )
  }
  expect(wrapper.findAll('.dt-data-view.is-fill')).toHaveLength(0)
  expect(wrapper.findAll('.dt-data-view__panel.dt-card')).toHaveLength(2)
  wrapper.unmount()
})

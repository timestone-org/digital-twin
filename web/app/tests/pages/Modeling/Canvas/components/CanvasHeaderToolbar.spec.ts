/**
 * @fileoverview 建模画布顶栏工具条测试，覆盖纯按钮跳转、权限门禁、训练与发布事件以及窄屏溢出收纳。
 */
import type { ModelingPipeline } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

import CanvasHeaderToolbar from '@/pages/Modeling/Canvas/components/CanvasHeaderToolbar.vue'
import { useAuthStore } from '@/stores/auth'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试用固定时间戳

// 测试用空建模流水线
const PIPELINE: ModelingPipeline = {
  id: 'p1',
  code: 'energy_fit',
  name: '能耗回归',
  description: null,
  node_count: 0,
  source_table_codes: [],
  created_by_name: null,
  created_at: STAMP,
  updated_at: STAMP,
  graph: { format_version: '1', nodes: [], edges: [] },
}

// 工具条默认挂载属性
const BASE_PROPS = {
  pipeline: PIPELINE,
  run: null,
  isReplaying: false,
  isReadonly: false,
  isDirty: true,
  isSaving: false,
  isRunning: false,
  isStarting: false,
  isRunBlocked: false,
  isSaveBlocked: false,
  isKeepingFrames: false,
}

/**
 * 挂载画布顶栏工具条并返回组件包装器与路由实例。
 * @param over 需要覆盖的默认属性
 */
async function mountToolbar(over: Record<string, unknown> = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:any(.*)', component: { template: '<div />' } }],
  })
  await router.push('/modeling/pipelines/p1')
  const wrapper = mount(CanvasHeaderToolbar, {
    attachTo: document.body,
    props: { ...BASE_PROPS, ...over },
    global: { plugins: [router] },
  })
  return { wrapper, router }
}

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/** 建模画布顶栏工具条交互与权限契约测试。 */
describe('CanvasHeaderToolbar', () => {
  /** 验证训练记录与训练模型采用纯按钮跳转且不嵌套链接与按钮。 */
  it('训练记录与训练模型是纯按钮跳转，不在 <a> 里套 <button>', async () => {
    vi.spyOn(useAuthStore(), 'can').mockReturnValue(true)
    const { wrapper, router } = await mountToolbar()

    expect(wrapper.find('a button').exists()).toBe(false)
    await wrapper.get('button[aria-label="训练记录"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(
      '/modeling/runs?pipeline_id=p1',
    )
    wrapper.unmount()
  })

  /** 验证训练并发布触发独立事件，普通训练与取消训练随运行状态切换。 */
  it('训练并发布发出独立意图，普通训练与取消训练按状态切换', async () => {
    vi.spyOn(useAuthStore(), 'can').mockReturnValue(true)
    const { wrapper } = await mountToolbar()

    await wrapper
      .findAll('button')
      .find((item) => item.text() === '训练并发布')
      ?.trigger('click')
    expect(wrapper.emitted('trainAndDeploy')).toEqual([[]])
    expect(wrapper.emitted('run')).toBeUndefined()

    await wrapper
      .findAll('button')
      .find((item) => item.text() === '开始训练')
      ?.trigger('click')
    expect(wrapper.emitted('run')).toEqual([[]])

    await wrapper.setProps({ isRunning: true })
    expect(wrapper.text()).not.toContain('训练并发布')
    await wrapper
      .findAll('button')
      .find((item) => item.text() === '取消训练')
      ?.trigger('click')
    expect(wrapper.emitted('cancel')).toEqual([[]])
    wrapper.unmount()
  })

  /** 验证缺少发布权限时隐藏训练并发布，窄屏下核心操作常驻且次要项收纳进溢出面板。 */
  it('没有发布权限时隐藏训练并发布，窄屏下保存与开始训练常驻而次要项进入溢出面板', async () => {
    vi.spyOn(useAuthStore(), 'can').mockImplementation(
      (codes) => !codes.includes(PERMISSION_CODES.modelingPublish),
    )
    const { wrapper, router } = await mountToolbar({ maxWidth: 160 })

    expect(wrapper.text()).not.toContain('训练并发布')
    expect(wrapper.find('button[aria-label="保存"]').exists()).toBe(true)
    expect(
      wrapper.findAll('button').some((item) => item.text() === '开始训练'),
    ).toBe(true)
    expect(wrapper.find('button[aria-label="训练模型"]').exists()).toBe(false)

    await wrapper.get('[data-test="toolbar-overflow-trigger"]').trigger('click')
    await flushPromises()
    document.body
      .querySelector<HTMLButtonElement>('[data-toolbar-overflow-item="models"]')
      ?.click()
    await flushPromises()

    expect(router.currentRoute.value.fullPath).toBe(
      '/modeling/models?pipeline_id=p1',
    )
    wrapper.unmount()
  })

  /** 验证溢出面板内的跳转、定时训练、训练并发布与回放退出动作可正常触发。 */
  it('溢出面板内可执行跳转、定时训练、训练并发布以及回放退出动作', async () => {
    vi.spyOn(useAuthStore(), 'can').mockReturnValue(true)
    const { wrapper, router } = await mountToolbar({
      isReplaying: true,
      maxWidth: 120,
    })

    await wrapper
      .findAll('button')
      .find((item) => item.text() === '回到编辑')
      ?.trigger('click')
    expect(wrapper.emitted('leaveReplay')).toHaveLength(1)

    await wrapper.get('[data-test="toolbar-overflow-trigger"]').trigger('click')
    await flushPromises()
    document.body
      .querySelector<HTMLButtonElement>('[data-toolbar-overflow-item="runs"]')
      ?.click()
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(
      '/modeling/runs?pipeline_id=p1',
    )

    await wrapper.get('[data-test="toolbar-overflow-trigger"]').trigger('click')
    await flushPromises()
    document.body
      .querySelector<HTMLButtonElement>(
        '[data-toolbar-overflow-item="trainAndDeploy"]',
      )
      ?.click()
    await flushPromises()
    expect(wrapper.emitted('trainAndDeploy')).toHaveLength(1)

    await wrapper.get('[data-test="toolbar-overflow-trigger"]').trigger('click')
    await flushPromises()
    document.body
      .querySelector<HTMLButtonElement>(
        '[data-toolbar-overflow-item="schedule"]',
      )
      ?.click()
    await flushPromises()
    wrapper.unmount()
  })
})

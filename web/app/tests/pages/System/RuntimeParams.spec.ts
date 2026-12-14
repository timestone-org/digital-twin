/**
 * @fileoverview 系统管理运行参数页：权限分组、检索过滤、竞态防错位、编辑弹窗联动。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { RuntimeParamItem, RuntimeParamSection } from '@dt/contracts'

import * as runtimeApi from '@/api/runtimeParams'
import RuntimeParamsDialog from '@/components/runtime/RuntimeParamsDialog.vue'
import RuntimeParamsPage from '@/pages/System/RuntimeParams/index.vue'
import { useAuthStore } from '@/stores/auth'

const AppShellStub = {
  template:
    '<div><aside><slot name="sidebar" /></aside><main><slot /></main></div>',
}

function makeItem(over: Partial<RuntimeParamItem> = {}): RuntimeParamItem {
  return {
    section: 'collect',
    key: 'plan_refresh_interval_s',
    envName: 'COLLECT_PLAN_REFRESH_INTERVAL_S',
    writeCode: 'collect:manage',
    label: '计划刷新周期',
    hint: '采集器重新拉取点位计划的间隔。',
    kind: 'int',
    unit: 's',
    step: 1,
    minimum: 1,
    maximum: 3600,
    tier: 'instant',
    danger: null,
    value: 30,
    defaultValue: 30,
    overridden: false,
    updatedBy: null,
    updatedByName: null,
    updatedAt: null,
    previousValue: null,
    ...over,
  }
}

function signIn(permissions: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    username: 'ops',
    role: { name: 'ops' },
    role_permissions: permissions,
    direct_permissions: [],
    permissions,
  } as never
  auth.accessToken = 'token'
}

function mountPage() {
  return mount(RuntimeParamsPage, {
    global: {
      stubs: {
        AppShell: AppShellStub,
        Teleport: true,
      },
    },
  })
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  signIn(['collect:view', 'collect:manage', 'opcua:view'])
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('系统管理运行参数页', () => {
  it('按权限过滤左侧分组并统一展示布尔与空值口径', async () => {
    vi.spyOn(runtimeApi, 'listRuntimeParams').mockResolvedValue([
      makeItem({
        key: 'archive_enabled',
        envName: 'COLLECT_ARCHIVE_ENABLED',
        label: '历史归档开关',
        kind: 'switch',
        unit: '',
        value: true,
        defaultValue: false,
        overridden: true,
      }),
      makeItem({
        key: 'note',
        envName: 'COLLECT_NOTE',
        label: '备注',
        kind: 'text',
        unit: '',
        value: '',
        defaultValue: '',
        overridden: false,
      }),
    ])
    const wrapper = mountPage()
    await flushPromises()

    const navLabels = wrapper
      .findAll('nav[aria-label="参数分组"] button')
      .map((button) => button.text().replace('›', '').trim())
    expect(navLabels).toEqual(['采集', '历史归档', '实时推送', 'OPC UA 推送'])
    expect(wrapper.text()).toContain('采集 · 2 项 · 1 项自定义')
    expect(wrapper.text()).toContain('开')
    expect(wrapper.text()).toContain('关')
    expect(wrapper.text()).toContain('空')
  })

  it('只读权限隐藏编辑按钮与操作列', async () => {
    signIn(['opcua:view'])
    vi.spyOn(runtimeApi, 'listRuntimeParams').mockResolvedValue([
      makeItem({
        section: 'opcua',
        key: 'publish_window_ms',
        envName: 'OPCUA_PUBLISH_WINDOW_MS',
        writeCode: 'opcua:manage',
        label: '推送窗口',
      }),
    ])
    const wrapper = mountPage()
    await flushPromises()

    expect(wrapper.text()).not.toContain('编辑参数')
    expect(wrapper.find('button[aria-label="编辑推送窗口"]').exists()).toBe(
      false,
    )
  })

  it('支持关键词检索与 DtCheckbox 仅看自定义过滤', async () => {
    vi.spyOn(runtimeApi, 'listRuntimeParams').mockResolvedValue([
      makeItem({
        key: 'flush_ms',
        envName: 'COLLECT_FLUSH_INTERVAL_MS',
        label: '刷盘窗口',
        overridden: true,
      }),
      makeItem({
        key: 'ttl_s',
        envName: 'COLLECT_SNAPSHOT_TTL_S',
        label: '快照生存期',
        overridden: false,
      }),
    ])
    const wrapper = mountPage()
    await flushPromises()

    await wrapper.get('input[aria-label="搜索本组参数"]').setValue('SNAPSHOT')
    expect(wrapper.text()).toContain('快照生存期')
    expect(wrapper.text()).not.toContain('刷盘窗口')

    await wrapper.get('input[aria-label="搜索本组参数"]').setValue('')
    const checkbox = wrapper.get('input[type="checkbox"]')
    await checkbox.setValue(true)
    expect(wrapper.text()).toContain('刷盘窗口')
    expect(wrapper.text()).not.toContain('快照生存期')

    await wrapper.get('input[aria-label="搜索本组参数"]').setValue('不存在')
    expect(wrapper.text()).toContain('没有匹配的参数')
  })

  it('打开编辑弹窗传递 focusKey，关闭后重拉一次；开着弹窗切分组不重复请求', async () => {
    const listSpy = vi
      .spyOn(runtimeApi, 'listRuntimeParams')
      .mockImplementation((section: RuntimeParamSection) =>
        Promise.resolve([
          makeItem({
            section,
            key: `${section}_k`,
            label: `${section}参数`,
            writeCode: section === 'opcua' ? 'opcua:manage' : 'collect:manage',
          }),
        ]),
      )
    const wrapper = mountPage()
    await flushPromises()
    expect(listSpy).toHaveBeenCalledTimes(1)

    await wrapper.get('button[aria-label="编辑collect参数"]').trigger('click')
    await flushPromises()
    const dialog = wrapper.getComponent(RuntimeParamsDialog)
    expect(dialog.props('focusKey')).toBe('collect_k')
    expect(listSpy).toHaveBeenCalledTimes(2)

    const opcuaBtn = wrapper
      .findAll('nav[aria-label="参数分组"] button')
      .find((button) => button.text().includes('OPC UA 推送'))
    await opcuaBtn?.trigger('click')
    await flushPromises()

    expect(wrapper.findComponent(RuntimeParamsDialog).exists()).toBe(false)
    expect(listSpy).toHaveBeenCalledTimes(3)
    expect(listSpy).toHaveBeenLastCalledWith('opcua', expect.any(AbortSignal))
  })

  it('关闭编辑弹窗后重新加载当前分组数据', async () => {
    const listSpy = vi
      .spyOn(runtimeApi, 'listRuntimeParams')
      .mockResolvedValue([makeItem()])
    const wrapper = mountPage()
    await flushPromises()
    expect(listSpy).toHaveBeenCalledTimes(1)

    const editTop = wrapper
      .findAll('button')
      .find((button) => button.text().trim() === '编辑参数')
    await editTop?.trigger('click')
    await flushPromises()
    expect(listSpy).toHaveBeenCalledTimes(2)

    wrapper
      .getComponent(RuntimeParamsDialog)
      .vm.$emit('update:modelValue', false)
    await flushPromises()
    expect(wrapper.findComponent(RuntimeParamsDialog).exists()).toBe(false)
    expect(listSpy).toHaveBeenCalledTimes(3)
  })

  it('⚠ 快速切换分组时，先发后到的旧响应不覆盖后选分组', async () => {
    let resolveSlow: ((rows: RuntimeParamItem[]) => void) | undefined
    const slow = new Promise<RuntimeParamItem[]>((resolve) => {
      resolveSlow = resolve
    })
    let firstSignal: AbortSignal | undefined
    vi.spyOn(runtimeApi, 'listRuntimeParams').mockImplementation(
      (section: RuntimeParamSection, signal?: AbortSignal) => {
        if (section === 'collect') {
          firstSignal = signal
          return slow
        }
        return Promise.resolve([
          makeItem({ section: 'opcua', key: 'win', label: 'OPC新参数' }),
        ])
      },
    )
    const wrapper = mountPage()
    await flushPromises()

    const opcuaBtn = wrapper
      .findAll('nav[aria-label="参数分组"] button')
      .find((button) => button.text().includes('OPC UA 推送'))
    await opcuaBtn?.trigger('click')
    await flushPromises()

    expect(firstSignal?.aborted).toBe(true)
    expect(wrapper.text()).toContain('OPC新参数')

    resolveSlow?.([
      makeItem({ section: 'collect', key: 'old', label: '过期参数' }),
    ])
    await flushPromises()
    expect(wrapper.text()).toContain('OPC新参数')
    expect(wrapper.text()).not.toContain('过期参数')
  })

  it('读取失败展示错误并支持重试恢复', async () => {
    const listSpy = vi
      .spyOn(runtimeApi, 'listRuntimeParams')
      .mockRejectedValueOnce(new Error('服务暂不可用'))
      .mockResolvedValueOnce([makeItem({ label: '重试成功参数' })])
    const wrapper = mountPage()
    await flushPromises()

    expect(wrapper.text()).toContain('服务暂不可用')
    const retry = wrapper
      .findAll('button')
      .find((button) => button.text().includes('重试'))
    expect(retry).toBeDefined()
    await retry?.trigger('click')
    await flushPromises()

    expect(listSpy).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('重试成功参数')
  })

  it('AI_ENABLED 为假时隐藏知识库与 AI 助手分组', async () => {
    vi.resetModules()
    vi.doMock('@/config/app', () => ({ AI_ENABLED: false }))
    const { runtimeGroups } = await import('@/config/runtimeGroups')
    const sections = runtimeGroups.map((group) => group.section)
    expect(sections).not.toContain('knowledge')
    expect(sections).not.toContain('assistant')
    expect(sections).toContain('collect')
    vi.doUnmock('@/config/app')
  })
})

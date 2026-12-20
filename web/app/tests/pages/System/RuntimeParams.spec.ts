/**
 * @fileoverview 系统管理运行参数页：主从模块切换、权限控制、表格/卡片双视图、检索与编辑弹窗联动。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { RuntimeParamItem, RuntimeParamSection } from '@dt/contracts'
import { DtIcon } from '@dt/ui'

import * as runtimeApi from '@/api/runtimeParams'
import { runtimeGroups } from '@/config/runtimeGroups'
import RuntimeParamsDialog from '@/pages/System/RuntimeParams/components/RuntimeParamsDialog.vue'
import RuntimeParamsPage from '@/pages/System/RuntimeParams/index.vue'
import { useAuthStore } from '@/stores/auth'

const AppShellStub = {
  template:
    '<div><header><slot name="actions" /></header><main><slot /></main></div>',
}

/**
 * 构造运行参数项测试数据。
 *
 * @param over 需要覆盖的参数字段。
 */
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

/**
 * 设置当前登录账号的权限码集合。
 *
 * @param permissions 账号持有的权限码列表。
 */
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

/** 挂载系统管理运行参数页面。 */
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
  localStorage.clear()
  setActivePinia(createPinia())
  signIn(['collect:view', 'collect:manage', 'opcua:view'])
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 系统管理运行参数页综合交互测试。 */
describe('系统管理运行参数页', () => {
  /** 验证按权限过滤左侧模块并展示统计、布尔值、空值及自定义来源。 */
  it('按权限过滤左侧业务模块并展示统计、布尔/空值与自定义来源', async () => {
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
        updatedByName: 'alice',
        previousValue: false,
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

    const navButtons = wrapper.findAll('nav[aria-label="参数分组"] button')
    const navLabels = navButtons.map((button) =>
      button.attributes('aria-label'),
    )
    expect(navLabels).toEqual(['采集', '历史归档', '实时推送', 'OPC UA 推送'])
    expect(navButtons[0]?.attributes('aria-current')).toBe('page')
    expect(navButtons[1]?.attributes('aria-current')).toBeUndefined()
    expect(wrapper.get('aside[aria-label="业务模块"]').text()).toContain('4')
    expect(wrapper.text()).toContain('共 2 项')
    expect(wrapper.text()).toContain('1 项已自定义')
    expect(wrapper.text()).toContain('由 alice 改自 关')
    expect(wrapper.text()).toContain('开')
    expect(wrapper.text()).toContain('关')
    expect(wrapper.text()).toContain('空')
  })

  /** 验证无任何分组查看权限时展示空态且不发起请求。 */
  it('没有任何分组查看权限时展示空态且不发请求', async () => {
    signIn([])
    const listSpy = vi.spyOn(runtimeApi, 'listRuntimeParams')
    const wrapper = mountPage()
    await flushPromises()

    expect(listSpy).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('暂无可查看的运行参数')
  })

  /** 验证只读账号隐藏编辑入口并显示只读标记。 */
  it('只读权限隐藏编辑按钮与操作列，并显示只读标记', async () => {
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

    expect(wrapper.text()).toContain('全部跟随环境默认')
    expect(wrapper.text()).toContain('只读')
    expect(wrapper.text()).not.toContain('编辑参数')
    expect(wrapper.find('button[aria-label="编辑推送窗口"]').exists()).toBe(
      false,
    )
  })

  /** 验证关键词检索、仅看自定义过滤及对应空态提示。 */
  it('支持关键词检索、仅看自定义开关过滤与区分空态提示', async () => {
    vi.spyOn(runtimeApi, 'listRuntimeParams').mockResolvedValue([
      makeItem({
        key: 'flush_ms',
        envName: 'COLLECT_FLUSH_INTERVAL_MS',
        label: '刷盘窗口',
        overridden: true,
        previousValue: 500,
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
    expect(wrapper.text()).toContain('匹配 1 / 2 项')

    await wrapper.get('input[aria-label="搜索本组参数"]').setValue('')
    const toggle = wrapper.get('button[role="switch"]')
    await toggle.trigger('click')
    expect(wrapper.text()).toContain('刷盘窗口')
    expect(wrapper.text()).not.toContain('快照生存期')

    await wrapper.get('input[aria-label="搜索本组参数"]').setValue('不存在')
    expect(wrapper.text()).toContain('没有匹配的参数')
  })

  /** 验证无自定义参数时开启「仅看自定义」展示专项空态。 */
  it('全组未自定义且打开「仅看自定义」时展示专项空态提示', async () => {
    vi.spyOn(runtimeApi, 'listRuntimeParams').mockResolvedValue([
      makeItem({ overridden: false }),
    ])
    const wrapper = mountPage()
    await flushPromises()

    await wrapper.get('button[role="switch"]').trigger('click')
    expect(wrapper.text()).toContain('暂无已自定义的参数')
  })

  /** 验证切换卡片视图后可从卡片直接打开定位编辑弹窗。 */
  it('支持切换卡片视图并从卡片直接打开定位编辑弹窗', async () => {
    vi.spyOn(runtimeApi, 'listRuntimeParams').mockResolvedValue([
      makeItem({
        key: 'flush_ms',
        label: '刷盘窗口',
        tier: 'reconnect',
        value: 200,
        defaultValue: 500,
        overridden: true,
        updatedByName: 'bob',
        previousValue: 500,
      }),
      makeItem({
        key: 'retry_s',
        label: '重连间隔',
        tier: 'restart',
        overridden: false,
      }),
    ])
    const wrapper = mountPage()
    await flushPromises()

    await wrapper.get('button[aria-label="卡片视图"]').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.param-card')).toHaveLength(2)
    expect(wrapper.text()).toContain('下次重连生效')
    expect(wrapper.text()).toContain('需重启进程')
    expect(wrapper.text()).toContain('由 bob 改自 500 s')
    expect(wrapper.text()).toContain('跟随部署环境变量')

    await wrapper.get('button[aria-label="编辑刷盘窗口"]').trigger('click')
    await flushPromises()
    expect(wrapper.getComponent(RuntimeParamsDialog).props('focusKey')).toBe(
      'flush_ms',
    )
  })

  /** 验证打开弹窗传递定位键、关闭后刷新且切换分组不重复请求。 */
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

    const opcuaBtn = wrapper.get(
      'nav[aria-label="参数分组"] button[aria-label="OPC UA 推送"]',
    )
    await opcuaBtn.trigger('click')
    await flushPromises()

    expect(wrapper.findComponent(RuntimeParamsDialog).exists()).toBe(false)
    expect(listSpy).toHaveBeenCalledTimes(3)
    expect(listSpy).toHaveBeenLastCalledWith('opcua', expect.any(AbortSignal))
  })

  /** 验证手动刷新与顶栏打开编辑弹窗关闭后的重载行为。 */
  it('详情头支持手动刷新，顶栏支持打开整组编辑弹窗并在关闭后重载', async () => {
    const listSpy = vi
      .spyOn(runtimeApi, 'listRuntimeParams')
      .mockResolvedValue([makeItem()])
    const wrapper = mountPage()
    await flushPromises()
    expect(listSpy).toHaveBeenCalledTimes(1)

    await wrapper.get('button[aria-label="刷新"]').trigger('click')
    await flushPromises()
    expect(listSpy).toHaveBeenCalledTimes(2)

    const editTop = wrapper
      .findAll('button')
      .find((button) => button.text().trim() === '编辑参数')
    await editTop?.trigger('click')
    await flushPromises()
    expect(listSpy).toHaveBeenCalledTimes(3)

    wrapper
      .getComponent(RuntimeParamsDialog)
      .vm.$emit('update:modelValue', false)
    await flushPromises()
    expect(wrapper.findComponent(RuntimeParamsDialog).exists()).toBe(false)
    expect(listSpy).toHaveBeenCalledTimes(4)
  })

  /** 验证快速切换分组时过期响应不会覆盖当前所选分组。 */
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

    await wrapper
      .get('nav[aria-label="参数分组"] button[aria-label="OPC UA 推送"]')
      .trigger('click')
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

  /** 验证读取失败时展示错误信息并支持重试恢复。 */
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

  /** 验证关闭 AI 功能开关时隐藏知识库与助手参数分组。 */
  it('AI_ENABLED 为假时隐藏知识库与 AI 助手分组', async () => {
    vi.resetModules()
    vi.doMock('@/config/app', () => ({ AI_ENABLED: false }))
    const { runtimeGroups: filtered } = await import('@/config/runtimeGroups')
    const sections = filtered.map((group) => group.section)
    expect(sections).not.toContain('knowledge')
    expect(sections).not.toContain('assistant')
    expect(sections).toContain('collect')
    vi.doUnmock('@/config/app')
  })

  /** 验证所有运行参数分组均配置有效图标与简短摘要。 */
  it('所有运行参数分组都具备已登记图标与简短摘要', () => {
    for (const group of runtimeGroups) {
      expect(group.summary.length).toBeGreaterThan(0)
      const iconWrapper = mount(DtIcon, { props: { name: group.icon } })
      expect(iconWrapper.find('svg').exists(), group.icon).toBe(true)
    }
  })
})

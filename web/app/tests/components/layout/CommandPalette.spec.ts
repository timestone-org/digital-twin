/** @fileoverview 全局命令面板条目整理、过滤与键盘交互测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import type { RouteLocationNormalizedLoaded } from 'vue-router'

import CommandPalette from '@/components/layout/CommandPalette.vue'
import {
  buildCommandEntries,
  filterCommandEntries,
  stepCommandIndex,
} from '@/components/layout/commandPalette'
import { WORKSPACE_KEY, type Workspace } from '@/features/workspace/context'
import { useAuthStore } from '@/stores/auth'

const push = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  useRoute: () => ({ path: '/', query: {} }),
}))

enableAutoUnmount(afterEach)

beforeEach(() => {
  push.mockReset()
  setActivePinia(createPinia())
  const auth = useAuthStore()
  auth.user = {
    username: 'admin',
    role: { name: 'admin' },
    role_permissions: ['dataset:view', 'route_rule:view', 'opcua:view'],
    direct_permissions: [],
    permissions: ['dataset:view', 'route_rule:view', 'opcua:view'],
  } as never
  auth.accessToken = 'token'
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 命令面板纯函数逻辑测试。 */
describe('commandPalette 纯函数', () => {
  /** 验证条目合并、多词筛选及索引循环步进逻辑。 */
  it('合并已打开页签、权限导航与个人中心，支持多词过滤与上下循环步进', () => {
    const tabRoute = {
      path: '/datasets/t1/records',
      fullPath: '/datasets/t1/records',
    } as RouteLocationNormalizedLoaded
    const entries = buildCommandEntries(
      [
        { key: 'home', label: '工作台', icon: 'layout-grid', to: '/' },
        {
          key: 'system',
          label: '系统管理',
          icon: 'settings',
          children: [
            {
              key: 'route-rules',
              label: '路由规则',
              icon: 'route',
              to: '/system/route-rules',
            },
          ],
        },
      ],
      [
        {
          key: 'ds-1',
          route: tabRoute,
          title: '能耗台账',
          cached: true,
          dirty: false,
          generation: 1,
        },
      ],
    )
    expect(entries.map((e) => e.id)).toEqual([
      'tab:ds-1',
      'nav:home',
      'nav:route-rules',
      'nav:profile',
    ])
    expect(filterCommandEntries(entries, '系统 路由')).toHaveLength(1)
    expect(filterCommandEntries(entries, '')).toHaveLength(4)
    expect(stepCommandIndex(0, -1, 3)).toBe(2)
    expect(stepCommandIndex(2, 1, 3)).toBe(0)
    expect(stepCommandIndex(0, 1, 0)).toBe(-1)
  })

  /** 验证同路径已打开页签与导航项按路径去重并保留原分组检索与带参页签。 */
  it('按完整路径对已打开页签与主导航去重，同时保留原分组检索词与不同查询参数页签', () => {
    const entries = buildCommandEntries(
      [
        { key: 'home', label: '工作台', icon: 'layout-grid', to: '/' },
        {
          key: 'system',
          label: '系统管理',
          icon: 'settings',
          children: [
            {
              key: 'route-rules',
              label: '路由规则',
              icon: 'route',
              to: '/system/route-rules',
            },
          ],
        },
        {
          key: 'modeling',
          label: '分析建模',
          icon: 'workflow',
          children: [
            {
              key: 'runs',
              label: '训练记录',
              icon: 'list-checks',
              to: '/modeling/runs',
            },
          ],
        },
      ],
      [
        {
          key: 'home-tab',
          route: { path: '/', fullPath: '/' } as RouteLocationNormalizedLoaded,
          title: '工作台',
          cached: true,
          dirty: false,
          generation: 1,
        },
        {
          key: 'rules-tab',
          route: {
            path: '/system/route-rules',
            fullPath: '/system/route-rules',
          } as RouteLocationNormalizedLoaded,
          title: '路由规则',
          cached: true,
          dirty: false,
          generation: 1,
        },
        {
          key: 'filtered-runs',
          route: {
            path: '/modeling/runs',
            fullPath: '/modeling/runs?pipeline_id=p1',
          } as RouteLocationNormalizedLoaded,
          title: '训练记录 · 空调',
          cached: true,
          dirty: false,
          generation: 1,
        },
      ],
    )

    expect(entries.filter((e) => e.to === '/')).toHaveLength(1)
    expect(entries.find((e) => e.to === '/')?.kind).toBe('tab')
    expect(entries.find((e) => e.to === '/')?.icon).toBe('layout-grid')
    expect(entries.filter((e) => e.to === '/system/route-rules')).toHaveLength(
      1,
    )
    expect(filterCommandEntries(entries, '主导航 工作台')).toHaveLength(1)
    expect(filterCommandEntries(entries, '系统 路由')).toHaveLength(1)
    expect(entries.some((e) => e.to === '/modeling/runs')).toBe(true)
    expect(entries.some((e) => e.to === '/modeling/runs?pipeline_id=p1')).toBe(
      true,
    )
  })
})

/** 命令面板组件交互测试。 */
describe('CommandPalette 组件', () => {
  /** 验证实时筛选、空结果展示、键盘导航及确认跳转关闭流程。 */
  it('支持实时筛选、上下键选择与回车/点击跳转并关闭弹窗', async () => {
    const fakeWorkspace: Workspace = {
      tabs: ref([
        {
          key: 'tab-1',
          route: {
            path: '/datasets/t1/columns',
            fullPath: '/datasets/t1/columns',
          } as RouteLocationNormalizedLoaded,
          title: '一号机组台账',
          cached: true,
          dirty: false,
          generation: 1,
        },
      ]),
      activeKey: ref('tab-1'),
      closing: ref(false),
      confirmingLogout: ref(false),
      canRetain: () => true,
      isClosing: () => false,
      close: () => Promise.resolve(undefined),
      closeOthers: () => Promise.resolve(undefined),
      evict: () => undefined,
      confirmLogout: () => Promise.resolve(true),
      update: () => undefined,
      registerGuard: () => () => undefined,
      recordDashboard: () => undefined,
    }

    const wrapper = mount(CommandPalette, {
      props: { modelValue: true },
      global: {
        stubs: { teleport: true },
        provide: { [WORKSPACE_KEY]: fakeWorkspace },
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('一号机组台账')
    expect(wrapper.text()).toContain('数据台账')
    expect(wrapper.text()).toContain('路由规则')

    const input = wrapper.get('[data-test="command-palette-input"]')
    await input.setValue('路由规则')
    await flushPromises()
    expect(wrapper.findAll('[data-test="command-palette-item"]')).toHaveLength(
      1,
    )

    await input.setValue('不存在的目标XYZ')
    await flushPromises()
    expect(wrapper.find('[data-test="command-palette-empty"]').exists()).toBe(
      true,
    )

    await input.setValue('台账')
    await flushPromises()
    const box = wrapper.get('[data-test="command-palette"]')
    await box.trigger('keydown', { key: 'ArrowDown' })
    await box.trigger('keydown', { key: 'ArrowUp' })
    await box.trigger('keydown', { key: 'Enter' })
    expect(push).toHaveBeenCalledWith('/datasets/t1/columns')
    expect(wrapper.emitted('update:modelValue')).toContainEqual([false])
  })
})

/** @fileoverview 全局命令面板（⌘K / Ctrl+K）条目整理、过滤与键盘交互契约。 */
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

describe('commandPalette 纯函数', () => {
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
})

describe('CommandPalette 组件', () => {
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

    // 空命中
    await input.setValue('不存在的目标XYZ')
    await flushPromises()
    expect(wrapper.find('[data-test="command-palette-empty"]').exists()).toBe(
      true,
    )

    // 键盘方向键 + Enter 跳转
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

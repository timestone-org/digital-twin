/**
 * @fileoverview 工作区大屏页签标题与版本联动契约。
 */
import { mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { RouteLocationNormalizedLoaded } from 'vue-router'
import type { DashboardPayload } from '@dt/contracts'

import {
  WORKSPACE_KEY,
  WORKSPACE_PAGE_KEY,
  type Workspace,
  type WorkspacePage,
  type WorkspaceTab,
} from '@/features/workspace/context'
import { useWorkspaceDashboard } from '@/features/workspace/useWorkspaceDashboard'

function makeDashboard(
  overrides: Partial<DashboardPayload> = {},
): DashboardPayload {
  return {
    id: 'dash-1',
    projectId: 'proj-1',
    name: '冷站大屏',
    description: '',
    designWidth: 1920,
    designHeight: 1080,
    schemaVersion: 2,
    rowVersion: 7,
    isPublic: false,
    createdAt: '',
    updatedAt: '',
    chromeJson: {},
    themeJson: {},
    nodes: [
      {
        id: 'node-1',
        dashboardId: 'dash-1',
        parentId: null,
        clientKey: null,
        moduleType: 'twin-2d',
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        zIndex: 1,
        isVisible: true,
        configJson: { __label: '主工艺图' },
        bindings: [],
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'node-2',
        dashboardId: 'dash-1',
        parentId: null,
        clientKey: null,
        moduleType: 'twin-2d',
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        zIndex: 2,
        isVisible: true,
        configJson: { __label: '   ' },
        bindings: [],
        createdAt: '',
        updatedAt: '',
      },
    ],
    ...overrides,
  }
}

function makeWorkspace(tab: WorkspaceTab | null) {
  const update = vi.fn()
  const recordDashboard = vi.fn()
  const tabs = ref<readonly WorkspaceTab[]>(tab ? [tab] : [])
  const workspace: Workspace = {
    tabs,
    activeKey: ref(tab?.key ?? ''),
    closing: ref(false),
    confirmingLogout: ref(false),
    canRetain: () => true,
    isClosing: () => false,
    close: () => Promise.resolve(undefined),
    closeOthers: () => Promise.resolve(undefined),
    evict: () => undefined,
    confirmLogout: () => Promise.resolve(true),
    update,
    registerGuard: () => () => undefined,
    recordDashboard,
  }
  return { workspace, update, recordDashboard }
}

function makeTab(
  name: string,
  params: Record<string, string>,
  title?: string,
): WorkspaceTab {
  const route = {
    name,
    params,
    meta: title === undefined ? {} : { title },
  } as RouteLocationNormalizedLoaded
  return {
    key: 'tab-1',
    route,
    title: '初始',
    cached: true,
    dirty: false,
    generation: 1,
  }
}

function mountHost(
  dashboardRef: { value: DashboardPayload | null },
  workspace: Workspace | null,
  page: WorkspacePage | null,
) {
  const Host = defineComponent({
    setup() {
      useWorkspaceDashboard(() => dashboardRef.value)
      return () => null
    },
  })
  const provide: Record<symbol, unknown> = {}
  if (workspace !== null) provide[WORKSPACE_KEY] = workspace
  if (page !== null) provide[WORKSPACE_PAGE_KEY] = page
  return mount(Host, { global: { provide } })
}

describe('useWorkspaceDashboard', () => {
  it('不在工作区上下文或无大屏/页签时静默跳过', () => {
    const dash = ref<DashboardPayload | null>(null)
    mountHost(dash, null, null)
    const { workspace, update } = makeWorkspace(null)
    const page: WorkspacePage = {
      key: 'tab-1',
      active: ref(true),
      cached: true,
    }
    mountHost(dash, workspace, page)
    dash.value = makeDashboard()
    expect(update).not.toHaveBeenCalled()
  })

  it('大屏编辑器使用“名称 · 编辑”并登记版本号', () => {
    const dash = ref<DashboardPayload | null>(makeDashboard())
    const { workspace, update, recordDashboard } = makeWorkspace(
      makeTab('dashboard-editor', {}),
    )
    const page: WorkspacePage = {
      key: 'tab-1',
      active: ref(true),
      cached: true,
    }
    mountHost(dash, workspace, page)
    expect(update).toHaveBeenCalledWith('tab-1', { title: '冷站大屏 · 编辑' })
    expect(recordDashboard).toHaveBeenCalledWith('dash-1', 7, 'tab-1')
  })

  it('子编辑器优先取节点 __label，空白或缺失时回退路由标题与默认“页面”', () => {
    const dash = ref<DashboardPayload | null>(makeDashboard())
    const page: WorkspacePage = {
      key: 'tab-1',
      active: ref(true),
      cached: true,
    }

    const named = makeWorkspace(
      makeTab('twin-2d-editor', { nodeId: 'node-1' }, '2D编辑'),
    )
    mountHost(dash, named.workspace, page)
    expect(named.update).toHaveBeenCalledWith('tab-1', {
      title: '冷站大屏 · 主工艺图',
    })

    const titled = makeWorkspace(
      makeTab('twin-2d-editor', { nodeId: 'node-2' }, '2D编辑'),
    )
    mountHost(dash, titled.workspace, page)
    expect(titled.update).toHaveBeenCalledWith('tab-1', {
      title: '冷站大屏 · 2D编辑',
    })

    const fallback = makeWorkspace(
      makeTab('twin-2d-editor', { nodeId: 'none' }),
    )
    mountHost(dash, fallback.workspace, page)
    expect(fallback.update).toHaveBeenCalledWith('tab-1', {
      title: '冷站大屏 · 页面',
    })
  })
})

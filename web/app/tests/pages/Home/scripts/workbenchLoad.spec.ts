/**
 * @fileoverview 验证项目与大屏列表加载的权限门禁、失败错误状态、总数保留及竞态防护。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import type { Page } from '@dt/contracts'

import * as dashboardApi from '@/api/dashboard'
import type { DashboardSummary, ProjectSummary } from '@/api/dashboardWire'
import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  loadDashboards,
  loadProjects,
  type WorkbenchState,
} from '@/pages/Home/scripts/workbenchLoad'

/**
 * 构造工作台加载状态对象。
 * @param canView 是否具有查看权限
 * @param selected 当前选中项目标识
 */
function stateOf(canView: boolean, selected: string | null): WorkbenchState {
  return {
    canView: computed(() => canView),
    projects: ref<ProjectSummary[]>([]),
    dashboards: ref<DashboardSummary[]>([]),
    dashboardTotal: ref(0),
    selectedProjectId: ref(selected),
    isLoading: ref(false),
    error: ref<string | null>(null),
  }
}

/**
 * 构造大屏摘要数据。
 * @param id 大屏标识
 */
function dashboard(id: string): DashboardSummary {
  return {
    id,
    projectId: 'p-1',
    name: id,
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    rowVersion: 1,
    schemaVersion: 1,
    isPublic: false,
    nodeCount: 0,
    createdAt: '2026-08-01T00:00:00Z',
    updatedAt: '2026-08-01T00:00:00Z',
  }
}

/**
 * 构造大屏分页响应。
 * @param items 当前页大屏条目
 * @param total 总条数
 */
function pageOf(
  items: DashboardSummary[],
  total = items.length,
): Page<DashboardSummary> {
  return { items, page: 1, size: 60, total }
}

afterEach(() => {
  vi.restoreAllMocks()
})

/** 项目列表加载契约。 */
describe('拉项目', () => {
  /** 验证缺少查看权限时不发起项目列表请求。 */
  it('没有查看权限时一个请求都不发', async () => {
    const list = vi.spyOn(dashboardApi, 'listProjects')
    await loadProjects(stateOf(false, null))
    expect(list).not.toHaveBeenCalled()
  })

  /** 验证项目列表加载失败时清空列表并记录错误提示。 */
  it('失败时清空列表并留下能读的错误', async () => {
    vi.spyOn(dashboardApi, 'listProjects').mockRejectedValue(
      new Error('后端挂了'),
    )
    const state = stateOf(true, 'p-1')
    await loadProjects(state)
    expect(state.projects.value).toEqual([])
    expect(state.error.value).not.toBeNull()
  })
})

/** 当前项目大屏列表加载契约。 */
describe('拉当前项目的大屏', () => {
  /** 验证未选中项目时清空列表与总数且不发起请求。 */
  it('没选项目时清空列表且不发请求', async () => {
    const list = vi.spyOn(dashboardApi, 'listDashboards')
    const state = stateOf(true, null)
    state.dashboards.value = [dashboard('d-old')]
    state.dashboardTotal.value = 1
    await loadDashboards(state, useRacedFetch())
    expect(list).not.toHaveBeenCalled()
    expect(state.dashboards.value).toEqual([])
    expect(state.dashboardTotal.value).toBe(0)
  })

  /** 验证加载失败时清空列表、归零总数并记录错误。 */
  it('失败时清空列表、归零总数并留下错误', async () => {
    vi.spyOn(dashboardApi, 'listDashboards').mockRejectedValue(
      new Error('超时'),
    )
    const state = stateOf(true, 'p-1')
    await loadDashboards(state, useRacedFetch())
    expect(state.dashboards.value).toEqual([])
    expect(state.dashboardTotal.value).toBe(0)
    expect(state.error.value).not.toBeNull()
    expect(state.isLoading.value).toBe(false)
  })

  /** 验证接口返回的总条数原样写入状态。 */
  it('总数原样带出来——列表被截断时页面要靠它说话', async () => {
    vi.spyOn(dashboardApi, 'listDashboards').mockResolvedValue(
      pageOf([dashboard('d-1')], 200),
    )
    const state = stateOf(true, 'p-1')
    await loadDashboards(state, useRacedFetch())
    expect(state.dashboardTotal.value).toBe(200)
  })

  /** 验证过期响应晚到时不覆盖较新的大屏列表。 */
  it('慢的那次后返回时既不写列表也不关掉加载态', async () => {
    const settlers: Array<(page: Page<DashboardSummary>) => void> = []
    vi.spyOn(dashboardApi, 'listDashboards').mockImplementation(
      () =>
        new Promise<Page<DashboardSummary>>((resolve) => {
          settlers.push(resolve)
        }),
    )
    const state = stateOf(true, 'p-1')
    const raced = useRacedFetch()
    const first = loadDashboards(state, raced)
    const second = loadDashboards(state, raced)

    settlers[1]?.(pageOf([dashboard('d-new')]))
    await second
    settlers[0]?.(pageOf([dashboard('d-stale')]))
    await first

    expect(state.dashboards.value.map((item) => item.id)).toEqual(['d-new'])
  })
})

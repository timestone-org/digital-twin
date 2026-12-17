/** @fileoverview 工作页签实例的增删、关闭确认与大屏版本失效。 */
import { computed, shallowRef, type ComputedRef, type Ref } from 'vue'
import type { RouteLocationNormalized, Router } from 'vue-router'
import type { Workspace, WorkspaceTab } from './context'
import { isWorkspaceRoute, shouldCacheRoute, workspaceKey } from './routePolicy'

export interface WorkspaceAccess {
  enabled: Readonly<Ref<boolean>>
  canAccess: (route: RouteLocationNormalized) => boolean
  reportError: (message: string) => void
}

export class WorkspaceTabs implements Workspace {
  private readonly operation = shallowRef<{ kind: 'close' | 'logout' } | null>(
    null,
  )
  readonly tabs = shallowRef<readonly WorkspaceTab[]>([])
  readonly closing = computed(() => this.operation.value !== null)
  readonly confirmingLogout = computed(
    () => this.operation.value?.kind === 'logout',
  )
  readonly activeKey: ComputedRef<string>
  private readonly guards = new Map<string, () => boolean | Promise<boolean>>()
  private readonly dashboardVersions = new Map<string, number>()
  private readonly approvedClose = new Set<number>()
  private nextGeneration = 0

  constructor(
    private readonly router: Router,
    private readonly access: WorkspaceAccess,
  ) {
    this.activeKey = computed(() =>
      access.enabled.value && isWorkspaceRoute(router.currentRoute.value)
        ? workspaceKey(router.currentRoute.value)
        : '',
    )
  }

  isClosing(key: string): boolean {
    const tab = this.tabs.value.find((entry) => entry.key === key)
    return tab === undefined || this.approvedClose.has(tab.generation)
  }

  canRetain(to: RouteLocationNormalized): boolean {
    return (
      this.access.enabled.value &&
      (isWorkspaceRoute(to) || to.name === 'dashboard-view')
    )
  }

  visit(): void {
    const route = this.router.currentRoute.value
    if (
      !this.access.enabled.value ||
      !isWorkspaceRoute(route) ||
      !this.access.canAccess(route)
    )
      return
    const key = workspaceKey(route)
    const existing = this.tabs.value.find((tab) => tab.key === key)
    if (existing !== undefined) {
      this.tabs.value = this.tabs.value.map((tab) =>
        tab === existing ? { ...tab, route } : tab,
      )
      return
    }
    this.tabs.value = [
      ...this.tabs.value,
      {
        key,
        route,
        title: route.meta.title ?? '页面',
        cached: shouldCacheRoute(route),
        dirty: false,
        generation: this.nextGeneration++,
      },
    ]
  }

  update(
    key: string,
    patch: Partial<Pick<WorkspaceTab, 'title' | 'dirty'>>,
  ): void {
    this.tabs.value = this.tabs.value.map((tab) =>
      tab.key === key ? { ...tab, ...patch } : tab,
    )
  }

  close(key: string): Promise<void> {
    return this.closeKeys([key])
  }

  closeOthers(): Promise<void> {
    const otherKeys = this.tabs.value
      .filter((tab) => tab.key !== '/' && tab.key !== this.activeKey.value)
      .map((tab) => tab.key)
    return this.closeKeys(otherKeys, true)
  }

  evict(matches: (tab: WorkspaceTab) => boolean): void {
    const removed = this.tabs.value.filter(
      (tab) => tab.key !== '/' && matches(tab),
    )
    if (removed.length === 0) return
    const activeTab = removed.find((tab) => tab.key === this.activeKey.value)
    const removedGenerations = new Set(removed.map((tab) => tab.generation))
    const remaining = this.tabs.value.filter(
      (tab) => !removedGenerations.has(tab.generation),
    )
    if (activeTab !== undefined) {
      const index = this.tabs.value.findIndex(
        (tab) => tab.generation === activeTab.generation,
      )
      const neighbor =
        remaining[Math.min(index, remaining.length - 1)] ?? remaining[0]
      const target = neighbor?.route.fullPath ?? '/'
      this.approvedClose.add(activeTab.generation)
      void this.router.replace(target).finally(() => {
        this.approvedClose.delete(activeTab.generation)
      })
    }
    this.tabs.value = remaining
    for (const tab of removed) {
      this.guards.delete(tab.key)
      const dashboardId = tab.route.params['dashboardId']
      if (typeof dashboardId === 'string') {
        this.dashboardVersions.delete(dashboardId)
      }
    }
  }

  confirmLogout(): Promise<boolean> {
    return this.runClosing('logout', async () => {
      const tabs = this.tabs.value
      const approved: WorkspaceTab[] = []
      for (const opened of tabs) {
        const tab = this.tabs.value.find(
          (entry) => entry.generation === opened.generation,
        )
        if (!tab || !(await this.approveClose(tab))) return false
        approved.push(tab)
      }
      // 后续守卫可能等待保存，期间产生的新草稿还没有确认退出。
      return (
        approved.length === this.tabs.value.length &&
        this.tabs.value.every((tab, index) => {
          const previous = approved[index]
          return (
            previous?.generation === tab.generation &&
            (!tab.dirty || previous.dirty)
          )
        })
      )
    })
  }

  registerGuard(
    key: string,
    guard: () => boolean | Promise<boolean>,
  ): () => void {
    this.guards.set(key, guard)
    return () => {
      if (this.guards.get(key) === guard) this.guards.delete(key)
    }
  }

  recordDashboard(id: string, version: number, origin: string): void {
    const previous = this.dashboardVersions.get(id)
    if (previous !== undefined && previous >= version) return
    this.dashboardVersions.set(id, version)
    if (previous === undefined) return
    this.tabs.value = this.tabs.value.map((tab) => {
      if (
        tab.key === origin ||
        !tab.cached ||
        tab.dirty ||
        tab.route.params['dashboardId'] !== id
      )
        return tab
      // ⚠ 子编辑器推进整屏版本；干净的旧页须重读，脏草稿绝不覆盖。
      return { ...tab, generation: this.nextGeneration++ }
    })
  }

  reset(): void {
    this.operation.value = null
    this.tabs.value = []
    this.guards.clear()
    this.approvedClose.clear()
    this.dashboardVersions.clear()
  }

  prune(): void {
    this.tabs.value = this.tabs.value.filter((tab) =>
      this.access.canAccess(tab.route),
    )
    const route = this.router.currentRoute.value
    if (
      this.access.enabled.value &&
      isWorkspaceRoute(route) &&
      !this.access.canAccess(route)
    ) {
      void this.router.replace({ name: 'forbidden' })
    }
  }

  private async approveClose(tab: WorkspaceTab): Promise<boolean> {
    if ((await this.guards.get(tab.key)?.()) === false) return false
    return this.tabs.value.some(
      (entry) => entry.key === tab.key && entry.generation === tab.generation,
    )
  }

  private async leaveCurrent(key: string): Promise<boolean> {
    const index = this.tabs.value.findIndex((entry) => entry.key === key)
    const neighbor = this.tabs.value[index - 1] ?? this.tabs.value[index + 1]
    const target = neighbor?.route.fullPath ?? '/'
    const failure = await this.router.push(target)
    return (
      failure === undefined &&
      this.router.currentRoute.value.fullPath === target
    )
  }

  private async remove(key: string, preserveActive: boolean): Promise<boolean> {
    const tab = this.tabs.value.find((entry) => entry.key === key)
    if (tab === undefined || key === '/') return true
    if (!(await this.approveClose(tab))) return false
    if (preserveActive && this.activeKey.value === key) return true
    this.approvedClose.add(tab.generation)
    try {
      if (this.activeKey.value === key && !(await this.leaveCurrent(key)))
        return false
    } finally {
      this.approvedClose.delete(tab.generation)
    }
    if (!this.tabs.value.some((entry) => entry.generation === tab.generation))
      return false
    this.tabs.value = this.tabs.value.filter(
      (entry) => entry.generation !== tab.generation,
    )
    this.guards.delete(key)
    return true
  }

  private async closeKeys(
    keys: readonly string[],
    preserveActive = false,
  ): Promise<void> {
    await this.runClosing('close', async () => {
      for (const key of keys) {
        if (preserveActive && this.activeKey.value === key) continue
        if (!(await this.remove(key, preserveActive))) return false
      }
      return true
    })
  }

  private async runClosing(
    kind: 'close' | 'logout',
    action: () => Promise<boolean>,
  ): Promise<boolean> {
    if (this.closing.value) return false
    const operation = { kind }
    this.operation.value = operation
    try {
      const accepted = await action()
      return this.operation.value === operation && accepted
    } catch (error) {
      if (this.operation.value === operation)
        this.access.reportError(
          error instanceof Error ? error.message : '关闭页面失败',
        )
      return false
    } finally {
      if (this.operation.value === operation) this.operation.value = null
    }
  }
}

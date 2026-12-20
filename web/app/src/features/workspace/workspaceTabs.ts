/** @fileoverview 管理工作页签实例的打开、更新、关闭确认与版本失效。 */
import { computed, shallowRef, type ComputedRef, type Ref } from 'vue'
import type { RouteLocationNormalized, Router } from 'vue-router'
import type { Workspace, WorkspaceTab } from './context'
import { isWorkspaceRoute, shouldCacheRoute, workspaceKey } from './routePolicy'

/** 工作页签所需的启用开关、权限判定与错误提示依赖。 */
export interface WorkspaceAccess {
  enabled: Readonly<Ref<boolean>>
  canAccess: (route: RouteLocationNormalized) => boolean
  reportError: (message: string) => void
}

/** 工作页签会话管理器，负责页签状态、关闭确认与失效清理。 */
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

  /**
   * 初始化工作页签管理器。
   * @param router 应用路由实例
   * @param access 会话启用状态、权限判定与错误提示接口
   */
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

  /**
   * 判断页签是否已确认关闭或已不在列表中。
   * @param key 页签标识
   */
  isClosing(key: string): boolean {
    const tab = this.tabs.value.find((entry) => entry.key === key)
    return tab === undefined || this.approvedClose.has(tab.generation)
  }

  /**
   * 判断导航至目标路由时是否允许保留当前缓存页签。
   * @param to 目标路由对象
   */
  canRetain(to: RouteLocationNormalized): boolean {
    return (
      this.access.enabled.value &&
      (isWorkspaceRoute(to) || to.name === 'dashboard-view')
    )
  }

  /** 根据当前路由打开或刷新对应工作页签。 */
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

  /**
   * 更新指定页签的标题或未保存状态。
   * @param key 页签标识
   * @param patch 待更新的页签字段
   */
  update(
    key: string,
    patch: Partial<Pick<WorkspaceTab, 'title' | 'dirty'>>,
  ): void {
    this.tabs.value = this.tabs.value.map((tab) =>
      tab.key === key ? { ...tab, ...patch } : tab,
    )
  }

  /**
   * 按关闭确认流程关闭单个页签。
   * @param key 目标页签标识
   */
  close(key: string): Promise<void> {
    return this.closeKeys([key])
  }

  /** 按关闭确认流程关闭除首页与当前页签外的其他页签。 */
  closeOthers(): Promise<void> {
    const otherKeys = this.tabs.value
      .filter((tab) => tab.key !== '/' && tab.key !== this.activeKey.value)
      .map((tab) => tab.key)
    return this.closeKeys(otherKeys, true)
  }

  /**
   * 强制移除匹配的失效页签，不触发未保存确认。
   * @param matches 判定页签是否应被移除的条件函数
   */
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

  /** 依次向所有已打开页签确认是否允许退出登录。 */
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

  /**
   * 为指定页签注册关闭或离开前的确认回调，并返回注销函数。
   * @param key 页签标识
   * @param guard 确认回调
   */
  registerGuard(
    key: string,
    guard: () => boolean | Promise<boolean>,
  ): () => void {
    this.guards.set(key, guard)
    return () => {
      if (this.guards.get(key) === guard) this.guards.delete(key)
    }
  }

  /**
   * 记录大屏保存版本，并使同大屏下其他未修改的缓存页签失效。
   * @param id 大屏标识
   * @param version 最新保存版本
   * @param origin 发起本次版本更新的页签标识
   */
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
      return { ...tab, generation: this.nextGeneration++ }
    })
  }

  /** 清空全部页签状态与已注册守卫。 */
  reset(): void {
    this.operation.value = null
    this.tabs.value = []
    this.guards.clear()
    this.approvedClose.clear()
    this.dashboardVersions.clear()
  }

  /** 移除当前账号已无权访问的页签并处理受限的当前路由。 */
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

  /**
   * 执行页签守卫并确认页签实例仍有效。
   * @param tab 待关闭的页签
   */
  private async approveClose(tab: WorkspaceTab): Promise<boolean> {
    if ((await this.guards.get(tab.key)?.()) === false) return false
    return this.tabs.value.some(
      (entry) => entry.key === tab.key && entry.generation === tab.generation,
    )
  }

  /**
   * 在关闭当前页签前导航至相邻页签或首页。
   * @param key 待离开的页签标识
   */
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

  /**
   * 校验守卫并移除指定页签。
   * @param key 目标页签标识
   * @param preserveActive 是否保留当前激活页签不关闭
   */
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

  /**
   * 顺序关闭指定集合中的页签。
   * @param keys 待关闭的页签标识列表
   * @param preserveActive 是否跳过当前激活页签
   */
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

  /**
   * 串行执行关闭或退出确认流程并统一上报错误。
   * @param kind 操作类型
   * @param action 待执行的异步确认任务
   */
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

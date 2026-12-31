/** @fileoverview 在运行态宿主内管理一次跨屏漫游续播。 */
import { DASHBOARD_ROAM_KEY, type DashboardRoamPort } from '@dt/twin-config'
import { provide, watch } from 'vue'

/** 跨屏漫游导航控制器所需的宿主选项。 */
interface RoamNavigationOptions {
  routeHandle: () => string
  loadedHandle: () => string
  push: (target: string) => Promise<unknown>
  replace: (target: string) => Promise<unknown>
}

/** 待交接的跨屏漫游导航意图。 */
interface RoamHandoff {
  target: string
  resume: boolean | undefined
  automatic: boolean
}

/** 为一个运行态页实例维护漫游状态与目标。 */
export class DashboardRoamNavigation {
  private readonly players = new Map<symbol, boolean>()
  private handoff: RoamHandoff | null = null
  private completing = false

  /**
   * 创建漫游导航控制器实例。
   * @param options 宿主路由与当前文档状态访问器
   */
  constructor(private readonly options: RoamNavigationOptions) {}

  /** 判断当前路由是否对应已加载的大屏文档。 */
  private ownsCurrentDocument(): boolean {
    const address = this.options.routeHandle()
    return address !== '' && address === this.options.loadedHandle()
  }

  readonly port: DashboardRoamPort = {
    consumeResume: () => {
      const handoff = this.handoff
      if (
        handoff?.target !== this.options.routeHandle() ||
        !this.ownsCurrentDocument()
      )
        return undefined
      this.handoff = null
      return handoff.resume
    },
    setPlaying: (owner, playing) => {
      if (playing === null) this.players.delete(owner)
      else if (this.ownsCurrentDocument()) this.players.set(owner, playing)
    },
    complete: (owner, dispatch) => {
      if (!this.ownsCurrentDocument() || !this.players.has(owner)) return
      this.completing = true
      try {
        dispatch()
      } finally {
        this.completing = false
      }
    },
  }

  /**
   * 执行挂起的跨屏漫游跳转并在失败或目标未切换时清理交接态。
   * @param intent 待执行的漫游交接意图
   */
  private async finishNavigation(intent: RoamHandoff): Promise<void> {
    try {
      await (intent.automatic
        ? this.options.replace(intent.target)
        : this.options.push(intent.target))
    } catch {
      if (this.handoff === intent) this.handoff = null
      return
    }
    if (this.handoff === intent && this.options.routeHandle() !== intent.target)
      this.handoff = null
  }

  /**
   * 发起向目标大屏的跨屏漫游导航。
   * @param target 目标大屏句柄
   */
  navigate(target: string): void {
    const address = this.options.routeHandle()
    if (target === '' || target === address || !this.ownsCurrentDocument())
      return
    if (this.handoff !== null && this.handoff.target !== address) return
    let resume: boolean | undefined
    if (this.players.size > 0)
      resume = [...this.players.values()].includes(true)
    if (this.completing) resume = true
    this.handoff = { target, resume, automatic: this.completing }
    void this.finishNavigation(this.handoff)
  }

  /** 在路由变化后清理旧页面播放器状态与失效交接态。 */
  routeChanged(): void {
    this.players.clear()
    if (this.handoff?.target !== this.options.routeHandle()) this.handoff = null
  }

  /** 清除当前的跨屏漫游交接状态。 */
  clearHandoff(): void {
    this.handoff = null
  }
}

/**
 * 注入跨屏漫游续播接口并返回导航触发函数。
 * @param options 宿主路由、当前文档状态与加载错误访问器
 */
export function useDashboardRoamNavigation(
  options: RoamNavigationOptions & { loadError: () => string | null },
): (target: string) => void {
  const navigation = new DashboardRoamNavigation(options)
  provide(DASHBOARD_ROAM_KEY, navigation.port)
  watch(options.routeHandle, () => navigation.routeChanged(), { flush: 'sync' })
  watch(options.loadError, (error) => {
    if (error !== null) navigation.clearHandoff()
  })
  return (target) => navigation.navigate(target)
}

/** @fileoverview 漫游场景与大屏导航宿主之间的续播接口。 */

export const DASHBOARD_ROAM_KEY = Symbol('dashboard roam')

export interface DashboardRoamPort {
  /** 消费当前大屏的一次续播请求；undefined 表示沿用场景自身的启动配置。 */
  consumeResume(): boolean | undefined
  /** 登记场景的播放状态；卸载时传 null 移除登记。 */
  setPlaying(owner: symbol, playing: boolean | null): void
  /** 自然播完时，在同一同步调用中派发联动。 */
  complete(owner: symbol, dispatch: () => void): void
}

/** @fileoverview 漫游场景与大屏导航宿主之间的续播接口。 */

export const DASHBOARD_ROAM_KEY = Symbol('dashboard roam') // 大屏漫游宿主注入键

/** 大屏导航宿主与漫游场景之间的交互契约。 */
export interface DashboardRoamPort {
  /** 消费当前大屏的一次续播请求。 */
  consumeResume(): boolean | undefined
  /**
   * 登记或移除场景的播放状态。
   * @param owner 场景实例标识
   * @param playing 播放状态，卸载时传 null 移除
   */
  setPlaying(owner: symbol, playing: boolean | null): void
  /**
   * 在漫游自然播完时派发联动动作。
   * @param owner 场景实例标识
   * @param dispatch 联动派发回调
   */
  complete(owner: symbol, dispatch: () => void): void
}

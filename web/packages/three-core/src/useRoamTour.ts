/** @fileoverview 将漫游时间线接入场景生命周期和大屏跨屏续播。 */
import {
  DASHBOARD_ROAM_KEY,
  buildRoamSegments,
  type DashboardRoamPort,
  type TwinRoamSegment,
  type TwinRoamTour,
} from '@dt/twin-config'
import {
  computed,
  inject,
  onBeforeUnmount,
  ref,
  watch,
  type ComputedRef,
  type Ref,
} from 'vue'

import { RoamRunner, type RoamTourDeps } from './roamRunner'

/** 宿主要用到的动作与两个状态。 */
export interface RoamTourController {
  /** 运行态该不该画播放控件。 */
  showControls: ComputedRef<boolean>
  playing: Ref<boolean>
  progress: Ref<{ segmentIndex: number; percent: number }>
  /** 场景内核装配好之后调一次：装监听、按配置决定要不要开播。 */
  attach: () => void
  /** 模型装载完成后才领取跨屏续播。 */
  setReady: (ready: boolean) => void
  /** 每帧推进；宿主把帧钟的时长换成毫秒喂进来。 */
  advance: (deltaMs: number) => void
  toggle: () => void
  next: () => void
  prev: () => void
  /** 停在当前位姿上；播放键的「暂停」走这里。 */
  pause: () => void
  /** 用户手动动了镜头：停播并重新计闲置。⚠ 切视点不叫它，闲置计时会照旧到点开播。 */
  interrupt: () => void
}

/** 绑定场景播放与其所属大屏的续播状态。 */
function useDashboardRoamRunner(
  deps: RoamTourDeps,
  tour: ComputedRef<TwinRoamTour>,
  segments: ComputedRef<readonly TwinRoamSegment[]>,
  hasTour: ComputedRef<boolean>,
) {
  const port = inject<DashboardRoamPort | null>(DASHBOARD_ROAM_KEY, null)
  const owner = Symbol('3d scene')
  const ready = ref(false)
  const runner = new RoamRunner(
    {
      ...deps,
      onComplete: () => {
        if (deps.onComplete === undefined) return
        if (port === null) deps.onComplete()
        else if (ready.value) port.complete(owner, deps.onComplete)
      },
    },
    tour,
    segments,
  )

  watch(segments, (value) => runner.retime(value))
  watch(
    [ready, hasTour, runner.playing],
    ([loaded, available, playing]) => {
      port?.setPlaying(owner, loaded && available ? playing : null)
    },
    { flush: 'sync' },
  )
  onBeforeUnmount(() => {
    runner.dispose()
    port?.setPlaying(owner, null)
  })

  function setReady(loaded: boolean): void {
    if (ready.value === loaded) return
    ready.value = loaded
    if (!loaded || !hasTour.value) return
    const previousPlaying = port?.consumeResume()
    if (previousPlaying !== undefined) runner.enter(previousPlaying)
  }

  return { runner, setReady }
}

/** 装上自动漫游及其状态。 */
export function useRoamTour(deps: RoamTourDeps): RoamTourController {
  const tour = computed(() => deps.config().roamTour)
  const segments = computed(() =>
    buildRoamSegments(deps.config().cameras, tour.value),
  )
  const hasTour = computed(
    () => tour.value.enabled && segments.value.length > 0,
  )
  const showControls = computed(() => hasTour.value && tour.value.showControls)
  const { runner, setReady } = useDashboardRoamRunner(
    deps,
    tour,
    segments,
    hasTour,
  )
  return {
    showControls,
    playing: runner.playing,
    progress: runner.progress,
    attach: () => runner.attach(),
    setReady,
    advance: (ms) => runner.advance(ms),
    toggle: () => runner.toggle(),
    next: () => runner.step(1),
    prev: () => runner.step(-1),
    pause: () => runner.pause(),
    interrupt: runner.onUserInput,
  }
}

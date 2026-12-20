/** @fileoverview 自动漫游时间线与大屏跨屏续播的生命周期接入。 */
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

/** 漫游控制器对外状态与操作接口。 */
export interface RoamTourController {
  /** 运行态是否显示播放控件。 */
  showControls: ComputedRef<boolean>
  playing: Ref<boolean>
  progress: Ref<{ segmentIndex: number; percent: number }>
  /** 绑定事件监听并按配置启动漫游。 */
  attach: () => void
  /** 通知模型装载完成状态以衔接跨屏续播。 */
  setReady: (ready: boolean) => void
  /** 按帧耗时（毫秒）推进漫游进度。 */
  advance: (deltaMs: number) => void
  toggle: () => void
  next: () => void
  prev: () => void
  /** 暂停在当前位姿。 */
  pause: () => void
  /** 响应用户手动操作镜头并中断当前播放。 */
  interrupt: () => void
}

/**
 * 绑定漫游执行器与大屏跨屏续播状态。
 * @param deps 漫游运行依赖
 * @param tour 当前漫游配置
 * @param segments 漫游航段列表
 * @param hasTour 是否具备可播放航段
 */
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

  /**
   * 更新模型就绪状态并衔接跨屏续播状态。
   * @param loaded 模型是否已完成装载
   */
  function setReady(loaded: boolean): void {
    if (ready.value === loaded) return
    ready.value = loaded
    if (!loaded || !hasTour.value) return
    const previousPlaying = port?.consumeResume()
    if (previousPlaying !== undefined) runner.enter(previousPlaying)
  }

  return { runner, setReady }
}

/**
 * 创建并管理自动漫游控制器。
 * @param deps 漫游运行依赖
 */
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

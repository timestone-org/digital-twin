/** @fileoverview 运行态漫游的时间线推进、相机切换与交互监听管理。 */
import {
  RoamTimeline,
  type TwinConfig,
  type TwinPose,
  type TwinRoamSegment,
  type TwinRoamTour,
} from '@dt/twin-config'
import { ref, type ComputedRef } from 'vue'

import { applyCameraPose, type SceneCore } from './sceneCore'

/** 漫游运行器所需的场景与回调依赖。 */
export interface RoamTourDeps {
  /** 获取场景核心；不可用时为空。 */
  core: () => SceneCore | null
  /** 获取归一化后的孪生配置。 */
  config: () => TwinConfig
  /** 获取模型参照跨度。 */
  span: () => number
  /** 镜头到达视点时触发。 */
  onViewpoint?: (id: string) => void
  /** 非循环路线自然结束时触发。 */
  onComplete?: () => void
}

/** 管理单条漫游路线的播放状态、时间线与相机位姿更新。 */
export class RoamRunner {
  readonly playing = ref(false)
  readonly progress = ref({ segmentIndex: 0, percent: 0 })

  private timeline: RoamTimeline
  private idleTimer = 0
  private attached: SceneCore | null = null

  /**
   * 创建漫游运行器。
   * @param deps 场景与回调依赖
   * @param tour 漫游配置响应式引用
   * @param segments 漫游路段响应式引用
   */
  constructor(
    private readonly deps: RoamTourDeps,
    private readonly tour: ComputedRef<TwinRoamTour>,
    private readonly segments: ComputedRef<readonly TwinRoamSegment[]>,
  ) {
    this.timeline = new RoamTimeline(segments.value, tour.value.loop)
  }

  /** 绑定场景交互监听并按配置启动自动播放或闲置计时。 */
  attach(): void {
    const core = this.deps.core()
    if (core === null || this.attached !== null) return
    this.attached = core
    core.controls.addEventListener('start', this.onUserInput)
    if (this.tour.value.enabled && this.tour.value.autoplay) this.play()
    else this.armIdleTimer()
  }

  /** 停止漫游并释放计时器与交互监听。 */
  dispose(): void {
    this.clearIdleTimer()
    this.attached?.controls.removeEventListener('start', this.onUserInput)
    this.attached = null
    this.timeline.stop()
    this.playing.value = false
  }

  /**
   * 按经过时长推进漫游并同步进度与播放状态。
   * @param deltaMs 本帧经过的毫秒数
   */
  advance(deltaMs: number): void {
    this.applyPose(this.timeline.advance(deltaMs))
    this.syncProgress()
    if (this.playing.value === this.timeline.isPlaying) return
    this.playing.value = this.timeline.isPlaying
    if (this.timeline.currentPhase === 'idle') this.deps.onComplete?.()
  }

  /** 同步当前路段索引与完成百分比。 */
  private syncProgress(): void {
    const segmentIndex = this.timeline.segmentIndex
    const percent = this.timeline.segmentProgress
    if (
      this.progress.value.segmentIndex !== segmentIndex ||
      this.progress.value.percent !== percent
    )
      this.progress.value = { segmentIndex, percent }
  }

  /** 开始或恢复播放漫游。 */
  play(): void {
    this.timeline.play()
    this.playing.value = this.timeline.isPlaying
  }

  /**
   * 进入新画面时重置漫游并按需续播。
   * @param playing 进入后是否继续播放
   */
  enter(playing: boolean): void {
    this.clearIdleTimer()
    this.timeline.stop()
    if (playing) {
      this.play()
      this.applyPose(this.timeline.pose())
    } else this.playing.value = false
  }

  /** 暂停漫游播放。 */
  pause(): void {
    this.timeline.pause()
    this.playing.value = false
  }

  /** 切换漫游的播放与暂停状态。 */
  toggle(): void {
    if (this.timeline.isPlaying) this.pause()
    else this.play()
  }

  /**
   * 跳转到相邻站点并立即应用相机位姿。
   * @param delta 跳转方向，正数前往下一站
   */
  step(delta: number): void {
    if (delta > 0) this.timeline.next()
    else this.timeline.prev()
    this.applyPose(this.timeline.pose())
  }

  /**
   * 使用新的路段序列重建漫游时间线。
   * @param segments 新的漫游路段列表
   */
  retime(segments: readonly TwinRoamSegment[]): void {
    const wasPlaying = this.timeline.isPlaying
    this.timeline = new RoamTimeline(segments, this.tour.value.loop)
    this.playing.value = false
    if (wasPlaying && this.tour.value.enabled) this.play()
    else if (this.attached !== null) this.armIdleTimer()
  }

  /**
   * 将位姿应用到相机并通知当前到达的视点。
   * @param pose 待应用的相机位姿
   */
  private applyPose(pose: TwinPose | null): void {
    const core = this.deps.core()
    if (core === null || pose === null) return
    applyCameraPose(core, pose, this.deps.span())
    const segment = this.segments.value[this.timeline.segmentIndex]
    if (segment === undefined) return
    const from = this.timeline.currentPhase === 'flying' && segment.flyMs > 0
    this.deps.onViewpoint?.(from ? segment.fromId : segment.toId)
  }

  /** 清除待触发的闲置自动播放计时器。 */
  private clearIdleTimer(): void {
    if (this.idleTimer !== 0) window.clearTimeout(this.idleTimer)
    this.idleTimer = 0
  }

  /** 按配置启动闲置自动播放计时器。 */
  private armIdleTimer(): void {
    this.clearIdleTimer()
    const tour = this.tour.value
    if (!tour.enabled || !tour.idleAutoplay) return
    if (this.segments.value.length === 0) return
    this.idleTimer = window.setTimeout(() => {
      this.idleTimer = 0
      this.play()
    }, tour.idleAutoplayDelayMs)
  }

  /** 响应用户手动操作，暂停漫游并重新计时闲置自动播放。 */
  readonly onUserInput = (): void => {
    this.pause()
    this.armIdleTimer()
  }
}

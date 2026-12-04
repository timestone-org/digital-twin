/** @fileoverview 运行态漫游的时间线、相机与可清理的交互监听。 */
import {
  RoamTimeline,
  type TwinConfig,
  type TwinPose,
  type TwinRoamSegment,
  type TwinRoamTour,
} from '@dt/twin-config'
import { ref, type ComputedRef } from 'vue'

import { applyCameraPose, type SceneCore } from './sceneCore'

export interface RoamTourDeps {
  /** 场景内核；WebGL 不可用时一直是 null。 */
  core: () => SceneCore | null
  /** ⚠ 必须是 `normalizeTwinConfig` 的输出：这里按引用比对，就地改字段不重建轨迹。 */
  config: () => TwinConfig
  /** 模型包围盒对角线；剪裁面要罩得住星空那一层壳。 */
  span: () => number
  /** 镜头到达的视点，包括没有列在手动选择器里的漫游站。 */
  onViewpoint?: (id: string) => void
  /** 非循环路线自然抵达末站后触发。 */
  onComplete?: () => void
}

/** 一条漫游时间线与相机动作。 */
export class RoamRunner {
  readonly playing = ref(false)
  readonly progress = ref({ segmentIndex: 0, percent: 0 })

  private timeline: RoamTimeline
  private idleTimer = 0
  private attached: SceneCore | null = null

  constructor(
    private readonly deps: RoamTourDeps,
    private readonly tour: ComputedRef<TwinRoamTour>,
    private readonly segments: ComputedRef<readonly TwinRoamSegment[]>,
  ) {
    this.timeline = new RoamTimeline(segments.value, tour.value.loop)
  }

  /** 装上轨道控制器的监听，并按配置决定开播还是等闲置。 */
  attach(): void {
    const core = this.deps.core()
    if (core === null || this.attached !== null) return
    this.attached = core
    core.controls.addEventListener('start', this.onUserInput)
    if (this.tour.value.enabled && this.tour.value.autoplay) this.play()
    else this.armIdleTimer()
  }

  /** 卸载收口：计时器、监听与时间线一起停。 */
  dispose(): void {
    this.clearIdleTimer()
    this.attached?.controls.removeEventListener('start', this.onUserInput)
    this.attached = null
    this.timeline.stop()
    this.playing.value = false
  }

  advance(deltaMs: number): void {
    this.applyPose(this.timeline.advance(deltaMs))
    this.syncProgress()
    if (this.playing.value === this.timeline.isPlaying) return
    this.playing.value = this.timeline.isPlaying
    if (this.timeline.currentPhase === 'idle') this.deps.onComplete?.()
  }

  private syncProgress(): void {
    const segmentIndex = this.timeline.segmentIndex
    const percent = this.timeline.segmentProgress
    if (
      this.progress.value.segmentIndex !== segmentIndex ||
      this.progress.value.percent !== percent
    )
      this.progress.value = { segmentIndex, percent }
  }

  play(): void {
    this.timeline.play()
    this.playing.value = this.timeline.isPlaying
  }

  /** 跨屏续播使用新屏的路线首站及上屏的播放状态。 */
  enter(playing: boolean): void {
    this.clearIdleTimer()
    this.timeline.stop()
    if (playing) {
      this.play()
      this.applyPose(this.timeline.pose())
    } else this.playing.value = false
  }

  pause(): void {
    this.timeline.pause()
    this.playing.value = false
  }

  toggle(): void {
    if (this.timeline.isPlaying) this.pause()
    else this.play()
  }

  /** 跳一站并立刻落位姿；`delta` 为正是下一站。 */
  step(delta: number): void {
    if (delta > 0) this.timeline.next()
    else this.timeline.prev()
    this.applyPose(this.timeline.pose())
  }

  /** 换一条时间线：段时长与站点顺序都在里面，接着用旧的会按旧轨迹飞。 */
  retime(segments: readonly TwinRoamSegment[]): void {
    const wasPlaying = this.timeline.isPlaying
    this.timeline = new RoamTimeline(segments, this.tour.value.loop)
    this.playing.value = false
    if (wasPlaying && this.tour.value.enabled) this.play()
    else if (this.attached !== null) this.armIdleTimer()
  }

  private applyPose(pose: TwinPose | null): void {
    const core = this.deps.core()
    if (core === null || pose === null) return
    applyCameraPose(core, pose, this.deps.span())
    const segment = this.segments.value[this.timeline.segmentIndex]
    if (segment === undefined) return
    const from = this.timeline.currentPhase === 'flying' && segment.flyMs > 0
    this.deps.onViewpoint?.(from ? segment.fromId : segment.toId)
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== 0) window.clearTimeout(this.idleTimer)
    this.idleTimer = 0
  }

  /** 闲置到点自动开播；没开这一档就一个计时器都不留。 */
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

  // ⚠ 立刻停播、不等这一段飞完：用户已经在手动看别处了，镜头还自己往前飞
  // 会变成两个人抢方向盘
  readonly onUserInput = (): void => {
    this.pause()
    this.armIdleTimer()
  }
}

/** @fileoverview 漫游轨迹时间线与播放状态机，按时间步长推进相机位姿。 */
import { isUsablePose } from './cameraSelect'
import { clampedOr } from './normalizeShared'
import type { TwinPose } from './roamPose'
import { RoamSpline, type RoamSplineSegment } from './roamSpline'
import type { TwinCamera, TwinRoamTour } from './types'

export const MAX_ROAM_STEP_MS = 100 // 单步推进上限（毫秒）

/** 轨迹上的单段定义，包含起止视点标识。 */
export interface TwinRoamSegment extends RoamSplineSegment {
  /** 本段起始视点标识。 */
  fromId: string
  /** 本段目标视点标识。 */
  toId: string
}

/** 时间线播放阶段；idle 表示非循环轨迹已结束并停留在终点。 */
export type TwinRoamPhase = 'flying' | 'holding' | 'idle'

/**
 * 解析漫游配置中有效且位姿可用的视点列表。
 * @param cameras 归一化后的视点列表
 * @param tour 归一化后的漫游配置
 */
export function roamTourStops(
  cameras: readonly TwinCamera[],
  tour: TwinRoamTour,
): TwinCamera[] {
  const byId = new Map(cameras.map((camera) => [camera.id, camera]))
  return tour.items
    .map((id) => byId.get(id))
    .filter(
      (camera): camera is TwinCamera =>
        camera !== undefined && isUsablePose(camera),
    )
}

/**
 * 从视点配置提取相机位姿。
 * @param camera 视点配置
 */
function poseOf(camera: TwinCamera): TwinPose {
  return {
    position: camera.position,
    target: camera.target,
    fov: camera.fov,
  }
}

/**
 * 构建单段漫游定义，逐段时长覆盖优先于全局配置。
 * @param tour 归一化后的漫游配置
 * @param from 起始视点
 * @param to 目标视点
 */
function segmentOf(
  tour: TwinRoamTour,
  from: TwinCamera,
  to: TwinCamera,
): TwinRoamSegment {
  const override = tour.segmentSettings[from.id]
  return {
    fromId: from.id,
    toId: to.id,
    from: poseOf(from),
    to: poseOf(to),
    flyMs: Math.max(0, override?.segmentMs ?? tour.segmentMs),
    holdMs: Math.max(0, override?.pauseMs ?? tour.pauseMs),
  }
}

/**
 * 将漫游配置展开为段列表；可用视点不足两个时返回空数组。
 * @param cameras 归一化后的视点列表
 * @param tour 归一化后的漫游配置
 */
export function buildRoamSegments(
  cameras: readonly TwinCamera[],
  tour: TwinRoamTour,
): TwinRoamSegment[] {
  const stops = roamTourStops(cameras, tour)
  const first = stops[0]
  const last = stops[stops.length - 1]
  if (first === undefined || last === undefined || stops.length < 2) return []
  const out = stops.flatMap((stop, index) => {
    const next = stops[index + 1]
    return next === undefined ? [] : [segmentOf(tour, stop, next)]
  })
  if (tour.loop) out.push(segmentOf(tour, last, first))
  return out
}

/** 漫游轨迹播放状态机，按外部喂入的时间步长推进当前位姿。 */
export class RoamTimeline {
  private readonly segments: readonly TwinRoamSegment[]
  private readonly loop: boolean
  private readonly spline: RoamSpline
  private index = 0
  private phase: TwinRoamPhase = 'flying'
  private elapsedMs = 0
  private running = false

  /**
   * 创建漫游时间线实例。
   * @param segments 漫游段列表
   * @param loop 走完最后一段后是否循环回到首段
   */
  constructor(segments: readonly TwinRoamSegment[], loop: boolean) {
    this.segments = segments
    this.loop = loop
    this.spline = new RoamSpline(segments, loop)
  }

  /** 是否正在播放。 */
  get isPlaying(): boolean {
    return this.running
  }

  /** 是否没有可播放的漫游段。 */
  get isEmpty(): boolean {
    return this.segments.length === 0
  }

  /** 当前段下标。 */
  get segmentIndex(): number {
    return this.index
  }

  /** 当前播放阶段。 */
  get currentPhase(): TwinRoamPhase {
    return this.phase
  }

  /** 当前段的飞行与停留完成百分比。 */
  get segmentProgress(): number {
    const segment = this.segments[this.index]
    if (segment === undefined) return 0
    const total = segment.flyMs + segment.holdMs
    if (total === 0 || this.phase === 'idle') return 100
    const elapsed =
      this.phase === 'holding' ? segment.flyMs + this.elapsedMs : this.elapsedMs
    return Math.min(100, Math.round((elapsed / total) * 100))
  }

  /** 开播；非循环走完之后再调是从头再来。 */
  play(): void {
    if (this.isEmpty) return
    if (this.phase === 'idle') this.rewind()
    this.running = true
  }

  /** 停在当前位姿上，`play` 能原地续上。 */
  pause(): void {
    this.running = false
  }

  /** 停下并回到起点。 */
  stop(): void {
    this.running = false
    this.rewind()
  }

  /** 跳到下一站；在播就接着播，暂停着就停在那一站。 */
  next(): void {
    this.jump(1)
  }

  /** 跳回上一站。 */
  prev(): void {
    this.jump(-1)
  }

  /**
   * 按时间步长推进播放并返回当前相机位姿；未播放或轨迹为空时返回 null。
   * @param deltaMs 距上次推进经过的毫秒数
   */
  advance(deltaMs: number): TwinPose | null {
    if (!this.running || this.isEmpty) return null
    this.consume(clampedOr(deltaMs, 0, 0, MAX_ROAM_STEP_MS))
    return this.pose()
  }

  /** 当前位姿；轨迹不成立时给 null。 */
  pose(): TwinPose | null {
    const segment = this.segments[this.index]
    if (segment === undefined) return null
    if (this.phase !== 'flying') return segment.to
    const progress = segment.flyMs > 0 ? this.elapsedMs / segment.flyMs : 1
    return this.spline.pose(this.index, progress, segment)
  }

  /** 重置到第一段起点。 */
  private rewind(): void {
    this.index = 0
    this.phase = 'flying'
    this.elapsedMs = 0
  }

  /**
   * 按相对偏移切换目标段并重置该段进度。
   * @param delta 段偏移量
   */
  private jump(delta: number): void {
    const count = this.segments.length
    if (count === 0) return
    this.index = (((this.index + delta) % count) + count) % count
    this.phase = 'flying'
    this.elapsedMs = 0
  }

  /** 当前阶段还要多久走完。 */
  private spanMs(): number {
    const segment = this.segments[this.index]
    if (segment === undefined) return 0
    return this.phase === 'flying' ? segment.flyMs : segment.holdMs
  }

  /**
   * 将时间步长分配到当前及后续阶段并按需切换。
   * @param stepMs 限制后的时间步长（毫秒）
   */
  private consume(stepMs: number): void {
    let left = this.elapsedMs + stepMs
    const limit = this.segments.length * 2 + 1
    for (let guard = 0; guard < limit; guard += 1) {
      const span = this.spanMs()
      if (left < span) break
      left -= span
      if (!this.toNextPhase()) {
        left = 0
        break
      }
    }
    this.elapsedMs = left
  }

  /** 结算完当前阶段进下一个；返回 false = 整条轨迹走完了。 */
  private toNextPhase(): boolean {
    if (this.phase === 'flying') {
      this.phase = 'holding'
      return true
    }
    const next = this.index + 1
    if (next < this.segments.length) {
      this.index = next
      this.phase = 'flying'
      return true
    }
    if (this.loop) {
      this.index = 0
      this.phase = 'flying'
      return true
    }
    this.phase = 'idle'
    this.running = false
    return false
  }
}

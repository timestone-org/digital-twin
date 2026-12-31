/** @fileoverview 模型内置动画播放控制器，根据配置与实时值驱动动画启停、循环与倍速。 */
import {
  animationCondition,
  type TwinAnimationControl,
  type TwinAnimationValues,
  type TwinModelAnimations,
} from '@dt/twin-config'
import * as THREE from 'three'

/**
 * 解析配置中需要播放且模型实际存在的动画名称集合。
 * @param config 归一化后的动画配置
 * @param available 模型可用的全部动画名称
 */
function activeNames(
  config: TwinModelAnimations,
  available: readonly string[],
): Set<string> {
  if (config.clips.length === 0) return new Set(available)
  return new Set(config.clips.filter((name) => available.includes(name)))
}

/** 模型动画播放控制器，负责管理剪辑播放状态与帧推进。 */
export class ModelAnimations {
  private readonly mixer: THREE.AnimationMixer | null
  private readonly active = new Set<string>()
  private readonly actions = new Map<string, THREE.AnimationAction>()

  /**
   * 为指定模型创建动画播放控制器。
   * @param root 模型根对象
   * @param clips 模型自带的动画剪辑列表
   */
  constructor(root: THREE.Object3D, clips: readonly THREE.AnimationClip[]) {
    if (clips.length === 0) {
      this.mixer = null
      return
    }
    const mixer = new THREE.AnimationMixer(root)
    for (const clip of clips) {
      const action = mixer.clipAction(clip)
      action.setLoop(THREE.LoopRepeat, Number.POSITIVE_INFINITY)
      this.actions.set(clip.name, action)
    }
    this.mixer = mixer
  }

  /** 模型包含的全部动画剪辑名称。 */
  get clipNames(): readonly string[] {
    return [...this.actions.keys()]
  }

  /** 当前正在播放的动画剪辑名称。 */
  get playingNames(): readonly string[] {
    return [...this.actions.entries()]
      .filter(([, action]) => action.isRunning())
      .map(([name]) => name)
  }

  /**
   * 按配置与实时值更新各段动画的启停、循环及速度。
   * @param config 归一化后的动画配置
   * @param values 各动画关联的实时点位值
   */
  apply(config: TwinModelAnimations, values: TwinAnimationValues = {}): void {
    if (this.mixer === null) return
    const wanted = config.enabled
      ? activeNames(config, this.clipNames)
      : new Set<string>()
    const controls = new Map(
      config.controls.map((control) => [control.clip, control]),
    )
    for (const [name, action] of this.actions) {
      const control = controls.get(name)
      if (control !== undefined) {
        this.applyControl(action, control, values[name])
        continue
      }
      action.timeScale = config.speed
      action.setLoop(THREE.LoopRepeat, Number.POSITIVE_INFINITY)
      action.clampWhenFinished = false
      if (wanted.has(name)) {
        if (
          !this.active.has(name) ||
          action.paused ||
          !action.enabled ||
          !action.isScheduled()
        ) {
          action.reset().play()
        }
        action.paused = false
        this.active.add(name)
      } else {
        action.stop()
        this.active.delete(name)
      }
    }
  }

  /**
   * 应用单段动画的条件控制规则。
   * @param action 动画动作实例
   * @param control 单段动画控制配置
   * @param value 当前绑定的点位值
   */
  private applyControl(
    action: THREE.AnimationAction,
    control: TwinAnimationControl,
    value: unknown,
  ): void {
    const matched =
      control.mode === 'point'
        ? animationCondition(control, value)
        : control.mode === 'always'
    action.timeScale = control.speed
    action.setLoop(
      control.loop === 'once' ? THREE.LoopOnce : THREE.LoopRepeat,
      Infinity,
    )
    action.clampWhenFinished = control.loop === 'once'
    if (matched === true) {
      if (!this.active.has(control.clip)) {
        if (control.restart || !action.isScheduled()) action.reset()
        action.paused = false
        action.play()
      } else if (
        control.loop === 'repeat' &&
        (action.paused || !action.enabled || !action.isScheduled())
      ) {
        action.reset()
        action.paused = false
        action.play()
      }
      this.active.add(control.clip)
      return
    }
    this.active.delete(control.clip)
    const behavior = matched === null ? control.missing : control.stop
    if (behavior === 'reset' || control.mode === 'off') action.stop()
    else action.paused = true
  }

  /**
   * 推进动画播放时间。
   * @param deltaS 距上一帧经过的秒数
   */
  update(deltaS: number): void {
    this.mixer?.update(deltaS)
  }

  /** 停止全部动画并释放播放资源。 */
  dispose(): void {
    this.mixer?.stopAllAction()
    for (const action of this.actions.values()) {
      this.mixer?.uncacheAction(action.getClip())
    }
    this.actions.clear()
    this.active.clear()
  }
}

/** @fileoverview 已加载模型的缺失动画识别与保存前清理。 */
import type { TwinConfig, TwinModelAnimations } from '@dt/twin-config'

/**
 * 计算配置中引用但已加载模型不存在的动画名称集合。
 * @param config 模型动画配置
 * @param clips 已加载的动画剪辑列表
 * @param status 模型加载状态
 */
export function missingAnimationNames(
  config: TwinModelAnimations,
  clips: readonly { name: string }[],
  status: string | undefined,
): ReadonlySet<string> {
  if (status !== 'ready') return new Set<string>()
  const available = new Set(clips.map((clip) => clip.name))
  return new Set(
    config.controls
      .filter((control) => !available.has(control.clip))
      .map((control) => control.clip),
  )
}

/**
 * 移除配置中属于缺失集合的动画控制项。
 * @param config 当前孪生配置
 * @param missing 缺失的动画名称集合
 */
export function removeMissingAnimations(
  config: TwinConfig,
  missing: ReadonlySet<string>,
): TwinConfig {
  if (missing.size === 0) return config
  return {
    ...config,
    model: {
      ...config.model,
      animations: {
        ...config.model.animations,
        controls: config.model.animations.controls.filter(
          (control) => !missing.has(control.clip),
        ),
      },
    },
  }
}

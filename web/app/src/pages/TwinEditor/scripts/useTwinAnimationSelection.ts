/** @fileoverview 管理模型动画选中、试播模式与缺失动画判定。 */
import type { TwinConfig } from '@dt/twin-config'
import type { ModelAnimationEntry } from '@dt/three-core'
import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'

import { missingAnimationNames } from './missingAnimations'
import type { TwinSelection } from './types'

/** 动画检查器的试播模式。 */
export type TwinAnimationTestMode = 'live' | 'play' | 'pause' | 'reset'

/** 模型动画选择与试播状态集合。 */
export interface TwinAnimationSelection {
  /** 模型加载状态。 */
  modelStatus: Ref<string>
  /** 模型包含的动画剪辑列表。 */
  animationClips: Ref<readonly ModelAnimationEntry[]>
  /** 当前选中的动画名；未选中时为 null。 */
  selectedAnimation: Ref<string | null>
  animationTest: Ref<TwinAnimationTestMode>
  currentAnimation: ComputedRef<ModelAnimationEntry | null>
  /** 配置中存在但当前模型缺失的动画名集合。 */
  missingAnimations: ComputedRef<ReadonlySet<string>>
  selectAnimation: (name: string) => void
  /** 清除动画选中并重置试播模式。 */
  resetAnimation: () => void
}

/**
 * 监听模型变化并重置动画列表与失效选中项。
 * @param config 获取当前草稿配置
 * @param state 需同步更新的动画状态集合
 */
function followModel(
  config: () => TwinConfig | null,
  state: Pick<
    TwinAnimationSelection,
    'modelStatus' | 'animationClips' | 'selectedAnimation' | 'missingAnimations'
  >,
): void {
  watch(
    [() => config()?.model.asset, () => config()?.model.variant],
    () => {
      state.modelStatus.value = 'loading'
      state.animationClips.value = []
    },
    { flush: 'sync' },
  )
  watch(state.missingAnimations, (missing) => {
    const selected = state.selectedAnimation.value
    if (selected !== null && missing.has(selected))
      state.selectedAnimation.value = null
  })
}

/**
 * 创建模型动画选中与试播状态。
 * @param config 获取当前草稿配置
 * @param selection 获取当前选中目标
 */
export function useTwinAnimationSelection(
  config: () => TwinConfig | null,
  selection: () => TwinSelection,
): TwinAnimationSelection {
  const modelStatus = ref('empty')
  const animationClips = ref<readonly ModelAnimationEntry[]>([])
  const selectedAnimation = ref<string | null>(null)
  const animationTest = ref<TwinAnimationTestMode>('live')
  const currentAnimation = computed(
    () =>
      animationClips.value.find(
        (item) => item.name === selectedAnimation.value,
      ) ?? null,
  )
  const missingAnimations = computed<ReadonlySet<string>>(() => {
    const current = config()
    return current === null
      ? new Set<string>()
      : missingAnimationNames(
          current.model.animations,
          animationClips.value,
          modelStatus.value,
        )
  })

  /** 清除动画选中并恢复默认试播状态。 */
  function resetAnimation(): void {
    selectedAnimation.value = null
    animationTest.value = 'live'
  }

  watch(selection, resetAnimation)
  followModel(config, {
    modelStatus,
    animationClips,
    selectedAnimation,
    missingAnimations,
  })

  return {
    modelStatus,
    animationClips,
    selectedAnimation,
    animationTest,
    currentAnimation,
    missingAnimations,
    selectAnimation: (name) => {
      selectedAnimation.value = name
      animationTest.value = 'live'
    },
    resetAnimation,
  }
}

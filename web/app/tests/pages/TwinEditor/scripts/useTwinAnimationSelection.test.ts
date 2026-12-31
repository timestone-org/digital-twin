/** @fileoverview 动画选中：换实体即退出、换模型清剪辑、模型里没了的动画自动退出选中。 */
import { normalizeTwinConfig, type TwinConfig } from '@dt/twin-config'
import { describe, expect, it } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'

import { useTwinAnimationSelection } from '@/pages/TwinEditor/scripts/useTwinAnimationSelection'
import {
  TWIN_SELECT_MODEL,
  type TwinSelection,
} from '@/pages/TwinEditor/scripts/types'

const CLIP = { name: 'spin', duration: 1, nodes: [], ambiguous: false } // 测试用动画剪辑信息

/**
 * 构造包含动画控制的测试配置。
 * @param asset 模型资源标识
 * @param clips 动画剪辑名称列表
 */
function configWith(asset: string, clips: string[] = []): TwinConfig {
  return normalizeTwinConfig({
    model: {
      asset,
      animations: { controls: clips.map((clip) => ({ clip, mode: 'always' })) },
    },
  })
}

/**
 * 初始化动画选中状态及响应作用域。
 * @param initial 初始孪生配置
 */
function setup(initial: TwinConfig = configWith('asset:a', ['spin'])) {
  const config = ref<TwinConfig | null>(initial)
  const selection = ref<TwinSelection>(TWIN_SELECT_MODEL)
  const scope = effectScope()
  const state = scope.run(() =>
    useTwinAnimationSelection(
      () => config.value,
      () => selection.value,
    ),
  )
  if (state === undefined) throw new Error('没装上')
  return { state, config, selection, scope }
}

/** 测试动画选中状态切换与缺失清理行为。 */
describe('动画选中', () => {
  /** 验证重选动画重置试播状态且切换大纲对象时退出动画选中。 */
  it('选中动画后试播回到跟配置走，换了大纲选中就退出', async () => {
    const { state, selection, scope } = setup()
    state.animationClips.value = [CLIP]
    state.selectAnimation('spin')
    state.animationTest.value = 'play'
    state.selectAnimation('spin')

    expect(state.animationTest.value).toBe('live')
    expect(state.currentAnimation.value).toEqual(CLIP)

    selection.value = { kind: 'parts', id: 'p1' }
    await nextTick()
    expect(state.selectedAnimation.value).toBeNull()
    scope.stop()
  })

  /** 验证更换模型资源时清空剪辑列表并重置加载状态。 */
  it('换模型时同步清掉旧剪辑并回到装载中', () => {
    const { state, config, scope } = setup()
    state.modelStatus.value = 'ready'
    state.animationClips.value = [CLIP]

    config.value = configWith('asset:b')

    expect(state.modelStatus.value).toBe('loading')
    expect(state.animationClips.value).toEqual([])
    scope.stop()
  })

  /** 验证模型加载后缺失动画被记录并自动取消选中。 */
  it('模型装好后配置里的动画不在模型里，就记为缺失并退出选中', async () => {
    const { state, scope } = setup()
    state.selectAnimation('spin')
    state.modelStatus.value = 'ready'
    state.animationClips.value = []
    await nextTick()

    expect([...state.missingAnimations.value]).toEqual(['spin'])
    expect(state.selectedAnimation.value).toBeNull()
    scope.stop()
  })
})

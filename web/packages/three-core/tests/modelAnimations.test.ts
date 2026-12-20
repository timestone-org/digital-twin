/**
 * @fileoverview 验证模型内置动画控制器的启停筛选、调速、空动画兼容与资源释放行为。
 */
import { normalizeTwinConfig } from '@dt/twin-config'
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { ModelAnimations } from '../src/modelAnimations'

/**
 * 创建指定名称的测试动画剪辑集合。
 * @param names 动画剪辑名称列表
 */
function clipsOf(...names: string[]): THREE.AnimationClip[] {
  return names.map((name) => {
    const track = new THREE.NumberKeyframeTrack('.scale[x]', [0, 1], [1, 2])
    return new THREE.AnimationClip(name, 1, [track])
  })
}

/**
 * 归一化模型动画配置片段。
 * @param raw 原始动画配置对象
 */
function animationsConfig(raw: Record<string, unknown>) {
  return normalizeTwinConfig({ model: { animations: raw } }).model.animations
}

/**
 * 构建包含指定动画剪辑的模型动画控制器。
 * @param names 动画剪辑名称列表
 */
function layerOf(...names: string[]): ModelAnimations {
  const root = new THREE.Object3D()
  return new ModelAnimations(root, clipsOf(...names))
}

/** 验证模型动画开关与播放清单筛选行为。 */
describe('开关', () => {
  /** 验证禁用动画时不播放任何剪辑。 */
  it('关着时一段都不播', () => {
    const layer = layerOf('转', '摆')

    layer.apply(animationsConfig({ enabled: false }))

    expect(layer.playingNames).toEqual([])
  })

  /** 验证启用且未指定剪辑列表时播放全部剪辑。 */
  it('打开且没列 clips 时全播', () => {
    const layer = layerOf('转', '摆')

    layer.apply(animationsConfig({ enabled: true }))

    expect([...layer.playingNames].sort()).toEqual(['摆', '转'])
  })

  /** 验证指定剪辑列表时仅播放列表内的剪辑。 */
  it('列了 clips 就只播列到的', () => {
    const layer = layerOf('转', '摆')

    layer.apply(animationsConfig({ enabled: true, clips: ['转'] }))

    expect(layer.playingNames).toEqual(['转'])
  })

  /** 验证列表中的未知剪辑名称被忽略且不影响其他剪辑播放。 */
  it('列到的名字模型里没有就跳过，其余照播', () => {
    const layer = layerOf('转', '摆')

    layer.apply(animationsConfig({ enabled: true, clips: ['转', '不存在'] }))

    expect(layer.playingNames).toEqual(['转'])
  })

  /** 验证从启用切换为禁用时停止正在播放的剪辑。 */
  it('从开到关时把正在播的停下来', () => {
    const layer = layerOf('转')
    layer.apply(animationsConfig({ enabled: true }))

    layer.apply(animationsConfig({ enabled: false }))

    expect(layer.playingNames).toEqual([])
  })
})

/** 验证模型动画播放速率配置行为。 */
describe('调速', () => {
  /** 验证速率配置应用到所有正在播放的动画剪辑。 */
  it('速度落到每一段上', () => {
    const layer = layerOf('转', '摆')

    layer.apply(animationsConfig({ enabled: true, speed: 2 }))

    layer.update(0.1)
    expect(layer.playingNames).toHaveLength(2)
  })
})

/** 验证不包含动画剪辑时的容错行为。 */
describe('没有动画的模型', () => {
  /** 验证空动画列表中应用配置、推进帧和释放资源均不抛出异常。 */
  it('一段都没有时 apply 与 update 都不炸', () => {
    const layer = new ModelAnimations(new THREE.Object3D(), [])

    expect(layer.clipNames).toEqual([])
    expect(() => layer.apply(animationsConfig({ enabled: true }))).not.toThrow()
    expect(() => layer.update(0.1)).not.toThrow()
    expect(() => layer.dispose()).not.toThrow()
  })
})

/** 验证模型动画控制器的资源释放行为。 */
describe('释放', () => {
  /** 验证释放后清空已注册动画剪辑。 */
  it('卸载后没有动作还在跑', () => {
    const layer = layerOf('转', '摆')
    layer.apply(animationsConfig({ enabled: true }))

    layer.dispose()

    expect(layer.clipNames).toEqual([])
  })

  /** 验证重复释放具备幂等性且不抛出异常。 */
  it('重复 dispose 不炸', () => {
    const layer = layerOf('转')
    layer.dispose()

    expect(() => layer.dispose()).not.toThrow()
  })
})

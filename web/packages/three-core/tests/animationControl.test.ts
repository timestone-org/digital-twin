/** @fileoverview 单动画点位控制、暂停续播与绑定重排契约。 */
import {
  normalizeTwinConfig,
  remapTwinBindings,
  twinSceneValues,
} from '@dt/twin-config'
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { ModelAnimations } from '../src/modelAnimations'

/**
 * 构造仅含动画控制项的场景配置。
 * @param controls 动画控制配置列表
 */
function config(controls: unknown[]) {
  return normalizeTwinConfig({ model: { animations: { controls } } })
}
/**
 * 构造按点位值触发暂停的单动画控制项。
 * @param clip 动画剪辑名称
 */
function control(clip: string) {
  return { clip, mode: 'point', operator: 'eq', threshold: 1, stop: 'pause' }
}

/** 验证独立动画控制、无效值过滤与绑定重排语义。 */
describe('独立动画', () => {
  /** 验证多个点位独立控制动画且暂停后从原位置继续播放。 */
  it('两个点位独立控制，重复值不重播，暂停后从原位置继续', () => {
    const root = new THREE.Object3D()
    const clips = ['a', 'b'].map(
      (name, index) =>
        new THREE.AnimationClip(name, 2, [
          new THREE.NumberKeyframeTrack(
            index === 0 ? '.position[x]' : '.position[y]',
            [0, 2],
            [0, 2],
          ),
        ]),
    )
    const layer = new ModelAnimations(root, clips)
    const animations = config([control('a'), control('b')]).model.animations
    layer.apply(animations, { a: 1, b: 0 })
    layer.update(0.3)
    expect(root.position.x).toBeCloseTo(0.3)
    expect(root.position.y).toBe(0)
    layer.apply(animations, { a: 1, b: 1 })
    layer.update(0.2)
    expect(root.position.x).toBeCloseTo(0.5)
    expect(root.position.y).toBeCloseTo(0.2)
    layer.apply(animations, { a: 0, b: 1 })
    layer.update(0.2)
    expect(root.position.x).toBeCloseTo(0.5)
    layer.apply(animations, { a: 1, b: 0 })
    layer.update(0.1)
    expect(root.position.x).toBeCloseTo(0.6)
    layer.dispose()
  })
  /** 验证空值和无效值不会误判为启动或停止状态。 */
  it('空值和无效值不误当作停止状态0或启动状态1', () => {
    const layer = new ModelAnimations(new THREE.Object3D(), [
      new THREE.AnimationClip('a', 1, []),
    ])
    const animations = config([{ ...control('a'), threshold: 0 }]).model
      .animations
    layer.apply(animations, { a: null })
    expect(layer.playingNames).toEqual([])
    layer.apply(animations, { a: false })
    expect(layer.playingNames).toEqual(['a'])
    layer.apply(animations, { a: 'bad' })
    expect(layer.playingNames).toEqual([])
    layer.dispose()
  })
  /** 验证动画绑定按身份重排且与运行态值缝合一致。 */
  it('绑定按动画身份重排，并与运行态缝合一致', () => {
    const before = config([control('a'), control('b')])
    const after = config([control('b'), control('a')])
    expect(
      remapTwinBindings(before, after, [
        { fieldKey: 'animationValues[0].value' },
      ]),
    ).toEqual([{ fieldKey: 'animationValues[1].value' }])
    expect(
      twinSceneValues(after, { animationValues: [{ value: 0 }, { value: 1 }] })
        .animations,
    ).toEqual({ b: 0, a: 1 })
    expect(
      normalizeTwinConfig(JSON.parse(JSON.stringify(before))).model.animations,
    ).toEqual(before.model.animations)
  })
})

/** 验证单次动画播至末尾后持续触发值不重播，复位后重新播放。 */
it('单次播放到末尾后持续运行值不重播，复位后重新启动', () => {
  const root = new THREE.Object3D()
  const clip = new THREE.AnimationClip('a', 1, [
    new THREE.NumberKeyframeTrack('.position[x]', [0, 1], [0, 1]),
  ])
  const layer = new ModelAnimations(root, [clip])
  const animations = config([{ ...control('a'), loop: 'once', stop: 'reset' }])
    .model.animations
  layer.apply(animations, { a: 1 })
  layer.update(1.2)
  expect(root.position.x).toBeCloseTo(1)
  layer.apply(animations, { a: 1 })
  layer.update(0.3)
  expect(root.position.x).toBeCloseTo(1)
  layer.apply(animations, { a: 0 })
  layer.update(0)
  expect(root.position.x).toBe(0)
  layer.apply(animations, { a: 1 })
  layer.update(0.3)
  expect(root.position.x).toBeCloseTo(0.3)
  layer.dispose()
})

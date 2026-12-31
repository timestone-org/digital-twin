/** @fileoverview 场景数值在动画、模型特效与部件效果上的元数据过滤测试。 */
import { describe, expect, it } from 'vitest'

import {
  TWIN_ANIMATION_BINDING_KEY,
  TWIN_MODEL_EFFECT_BINDING_KEY,
  TWIN_PART_EFFECT_BINDING_KEY,
  animationRowFieldKey,
  modelEffectRowFieldKey,
  partEffectRowFieldKey,
} from '../src/constants'
import { normalizeTwinConfig } from '../src/normalize'
import { twinSceneValues } from '../src/sceneValues'

/** 构造包含动画、模型特效与部件效果的测试配置。 */
function sampleConfig() {
  return normalizeTwinConfig({
    model: {
      animations: {
        controls: [
          { clip: 'fan', mode: 'condition', operator: 'gt', threshold: 0 },
          { clip: 'pump', mode: 'condition', operator: 'gt', threshold: 0 },
        ],
      },
      effect: {
        enabled: true,
        effectId: 'eff-1',
        variables: [
          { key: 'temp', mode: 'binding' },
          { key: 'flow', mode: 'binding' },
        ],
      },
    },
    parts: [
      {
        id: 'p1',
        label: '一号机',
        nodes: ['mesh-1'],
        effect: { enabled: true, preset: 'pulse' },
      },
      {
        id: 'p2',
        label: '二号机',
        nodes: ['mesh-2'],
        effect: { enabled: true, preset: 'pulse' },
      },
    ],
  })
}

/** 场景动画、模型特效与部件效果元数据过滤测试。 */
describe('twinSceneValues 动画/模型特效/部件效果元数据过滤', () => {
  /** 验证在线状态仅保留正常且未过期的槽位读数。 */
  it('在线状态下丢弃过期或异常槽，保留正常槽', () => {
    const config = sampleConfig()
    const out = twinSceneValues(
      config,
      {
        [TWIN_ANIMATION_BINDING_KEY]: [{ value: 1 }, { value: 2 }],
        [TWIN_MODEL_EFFECT_BINDING_KEY]: [{ value: 35 }, { value: 40 }],
        [TWIN_PART_EFFECT_BINDING_KEY]: [{ value: 1 }, { value: 1 }],
      },
      {
        connectionState: 'open',
        slots: {
          [animationRowFieldKey(0)]: { state: 'ok', isStale: true },
          [animationRowFieldKey(1)]: { state: 'ok', isStale: false },
          [modelEffectRowFieldKey(0)]: { state: 'error' },
          [modelEffectRowFieldKey(1)]: { state: 'ok', isStale: false },
          [partEffectRowFieldKey(0)]: { state: 'pending' },
          [partEffectRowFieldKey(1)]: { state: 'ok', isStale: false },
        },
      },
    )

    expect(out.animations).toEqual({ fan: null, pump: 2 })
    expect(out.modelEffects).toEqual({ flow: 40 })
    expect(out.effectParts).toEqual({ p2: { value: 1 } })
  })

  /** 验证断线状态过滤实时槽并保留非实时槽读数。 */
  it('通道断线时丢弃实时槽，但保留 dependsOnRealtime=false 的台账/常量槽', () => {
    const config = sampleConfig()
    const out = twinSceneValues(
      config,
      {
        [TWIN_ANIMATION_BINDING_KEY]: [{ value: 1 }, { value: 1 }],
        [TWIN_MODEL_EFFECT_BINDING_KEY]: [{ value: 35 }, { value: 40 }],
        [TWIN_PART_EFFECT_BINDING_KEY]: [{ value: 1 }, { value: 1 }],
      },
      {
        connectionState: 'closed',
        slots: {
          [animationRowFieldKey(0)]: {
            state: 'ok',
            timestampMs: 1000,
            dependsOnRealtime: true,
          },
          [animationRowFieldKey(1)]: {
            state: 'ok',
            timestampMs: 1000,
            dependsOnRealtime: false,
          },
          [modelEffectRowFieldKey(0)]: {
            state: 'ok',
            timestampMs: 1000,
            dependsOnRealtime: true,
          },
          [modelEffectRowFieldKey(1)]: {
            state: 'ok',
            dependsOnRealtime: false,
          },
          [partEffectRowFieldKey(0)]: {
            state: 'ok',
            timestampMs: 1000,
            dependsOnRealtime: true,
          },
          [partEffectRowFieldKey(1)]: {
            state: 'ok',
            dependsOnRealtime: false,
          },
        },
      },
    )

    expect(out.animations).toEqual({ fan: null, pump: 1 })
    expect(out.modelEffects).toEqual({ flow: 40 })
    expect(out.effectParts).toEqual({ p2: { value: 1 } })
  })
})

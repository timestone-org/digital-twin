/** @fileoverview 模型特效配置归一化、绑定重映射与单变量求值单测。 */
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_MODEL_EFFECT,
  TWIN_MODEL_EFFECT_BINDING_KEY,
  modelEffectRowFieldKey,
  modelEffectValuesOf,
  normalizeModelEffect,
  normalizeTwinConfig,
  remapTwinBindings,
  resolveModelEffectScalar,
  twinBindingRows,
  twinSceneValues,
} from '../src'

describe('normalizeModelEffect', () => {
  it('缺省与非法输入回落到关闭状态', () => {
    expect(normalizeModelEffect(undefined)).toEqual(DEFAULT_MODEL_EFFECT)
    expect(normalizeModelEffect('invalid')).toEqual(DEFAULT_MODEL_EFFECT)
  })

  it('变量列表去重保序并清洗非法模式与数字', () => {
    const result = normalizeModelEffect({
      enabled: true,
      effectId: '  0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e6f ',
      theme: ' cyber ',
      xray: true,
      showControls: true,
      layerOverrides: { airflow: false, ' ': true, bad: 'yes' },
      variables: [
        {
          key: ' fanFrequency ',
          mode: 'point',
          staticValue: 45,
          scale: 2,
          offset: -1,
          fallback: 10,
        },
        { key: 'fanFrequency', mode: 'static', staticValue: 99 },
        { key: 'coolingValve', mode: 'unknown', staticValue: Number.NaN },
      ],
    })
    expect(result).toEqual({
      enabled: true,
      effectId: '0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e6f',
      theme: 'cyber',
      xray: true,
      showControls: true,
      layerOverrides: { airflow: false },
      variables: [
        {
          key: 'fanFrequency',
          mode: 'point',
          staticValue: 45,
          scale: 2,
          offset: -1,
          fallback: 10,
        },
        {
          key: 'coolingValve',
          mode: 'default',
          staticValue: 0,
          scale: 1,
          offset: 0,
          fallback: 0,
        },
      ],
    })
  })
})

describe('模型特效绑定行与实时求值', () => {
  it('按变量控制顺序生成绑定行、缝合值并在重排时保持绑定对齐', () => {
    const before = normalizeTwinConfig({
      model: {
        effect: {
          enabled: true,
          effectId: '0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e6f',
          variables: [
            { key: 'fanFrequency', mode: 'point' },
            { key: 'coolingValve', mode: 'point' },
          ],
        },
      },
    })
    const rows = twinBindingRows(before).filter(
      (row) => row.slotKey === TWIN_MODEL_EFFECT_BINDING_KEY,
    )
    expect(rows.map((row) => row.fieldKey)).toEqual([
      modelEffectRowFieldKey(0),
      modelEffectRowFieldKey(1),
    ])

    const sceneVals = twinSceneValues(before, {
      [TWIN_MODEL_EFFECT_BINDING_KEY]: [{ value: 45 }, { value: 78 }],
    })
    expect(sceneVals.modelEffects).toEqual({
      fanFrequency: 45,
      coolingValve: 78,
    })

    const after = normalizeTwinConfig({
      model: {
        effect: {
          enabled: true,
          effectId: '0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e6f',
          variables: [{ key: 'coolingValve', mode: 'point' }],
        },
      },
    })
    const remapped = remapTwinBindings(before, after, [
      { fieldKey: modelEffectRowFieldKey(0), nodeKey: 's:freq' },
      { fieldKey: modelEffectRowFieldKey(1), nodeKey: 's:cool' },
    ])
    expect(remapped).toEqual([
      { fieldKey: modelEffectRowFieldKey(0), nodeKey: 's:cool' },
    ])
  })

  it('resolveModelEffectScalar 支持默认、固定、点位映射、布尔与掉线回退', () => {
    expect(resolveModelEffectScalar(undefined, 99, 42)).toBe(42)
    expect(
      resolveModelEffectScalar(
        {
          key: 'a',
          mode: 'static',
          staticValue: 33,
          scale: 1,
          offset: 0,
          fallback: 0,
        },
        99,
        42,
      ),
    ).toBe(33)
    const pointCtrl = {
      key: 'a',
      mode: 'point' as const,
      staticValue: 0,
      scale: 2,
      offset: 5,
      fallback: 12,
    }
    expect(resolveModelEffectScalar(pointCtrl, 10, 42)).toBe(25)
    expect(resolveModelEffectScalar(pointCtrl, true, 42)).toBe(7)
    expect(resolveModelEffectScalar(pointCtrl, false, 42)).toBe(5)
    expect(resolveModelEffectScalar(pointCtrl, undefined, 42)).toBe(12)
    expect(
      resolveModelEffectScalar({ ...pointCtrl, scale: 1e308 }, 1e10, 42),
    ).toBe(12)
    expect(modelEffectValuesOf([pointCtrl], [{ value: 18 }]).a).toBe(18)
    expect(modelEffectValuesOf([pointCtrl], 'bad')).toEqual({})
    expect(modelEffectValuesOf([pointCtrl], [{ other: 1 }])).toEqual({})
    expect(
      normalizeModelEffect({
        variables: [null, { key: '  ' }, { key: 'ok' }],
      }).variables,
    ).toHaveLength(1)
  })
})

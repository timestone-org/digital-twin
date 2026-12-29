/** @fileoverview 模型特效配置归一化、绑定重映射与单变量求值测试。 */
import { describe, expect, it } from 'vitest'

import {
  remapTwinBindings,
  twinBindingRows,
  twinRowsOfModel,
} from '../src/bindingRows'
import {
  TWIN_MODEL_EFFECT_BINDING_KEY,
  modelEffectRowFieldKey,
} from '../src/constants'
import { collectTwinConfigIssues } from '../src/issues'
import {
  DEFAULT_MODEL_EFFECT,
  modelEffectValuesOf,
  normalizeModelEffect,
  resolveModelEffectScalar,
} from '../src/modelEffectControl'
import { normalizeTwinConfig } from '../src/normalize'
import { collectSceneLegend } from '../src/sceneTools'
import { twinSceneValues } from '../src/sceneValues'

/** 验证模型特效配置归一化的默认值与清洗规则。 */
describe('normalizeModelEffect', () => {
  /** 验证缺失与非法输入回落到默认关闭配置。 */
  it('缺省与非法输入回落到关闭状态', () => {
    expect(normalizeModelEffect(undefined)).toEqual(DEFAULT_MODEL_EFFECT)
    expect(normalizeModelEffect('invalid')).toEqual(DEFAULT_MODEL_EFFECT)
  })

  /** 验证变量列表去重保序及非法模式与数值清洗。 */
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
          label: ' 风机频率 ',
          unit: ' Hz ',
          min: 0,
          max: 50,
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
          label: '风机频率',
          unit: 'Hz',
          min: 0,
          max: 50,
          mode: 'point',
          staticValue: 45,
          scale: 2,
          offset: -1,
          fallback: 10,
        },
        {
          key: 'coolingValve',
          label: '',
          unit: '',
          min: null,
          max: null,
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

/** 验证模型特效绑定行生成、重映射与标量求值。 */
describe('模型特效绑定行与实时求值', () => {
  /** 验证变量绑定行生成、值缝合与重排对齐。 */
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

  /** 验证默认、固定、点位映射、布尔与异常回退求值。 */
  it('resolveModelEffectScalar 支持默认、固定、点位映射、布尔与掉线回退', () => {
    expect(resolveModelEffectScalar(undefined, 99, 42)).toBe(42)
    const defaultCtrl = {
      key: 'a',
      label: '',
      unit: '',
      min: null,
      max: null,
      mode: 'default' as const,
      staticValue: 0,
      scale: 1,
      offset: 0,
      fallback: 12,
    }
    expect(resolveModelEffectScalar(defaultCtrl, undefined, 42)).toBe(42)
    expect(resolveModelEffectScalar(defaultCtrl, 68, 42)).toBe(68)
    expect(
      resolveModelEffectScalar(
        {
          key: 'a',
          label: '',
          unit: '',
          min: null,
          max: null,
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
      label: '',
      unit: '',
      min: null,
      max: null,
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

  /** 验证变量标签生成、模型行筛选、配置诊断与图例去重。 */
  it('持久化变量中文名与单位反映到绑定行标签，并支持模型行收窄、巡检与图例扩展', () => {
    const cfg = normalizeTwinConfig({
      model: {
        asset: 'asset:0192f0aa-0000-7000-8000-000000000001',
        effect: {
          enabled: true,
          effectId: '0192f0aa-0000-7000-8000-000000000002',
          variables: [
            {
              key: 'fanFrequency',
              label: '风机频率',
              unit: 'Hz',
              min: 0,
              max: 50,
            },
            { key: 'fault', label: '故障状态', unit: '' },
          ],
        },
      },
    })
    const rows = twinBindingRows(cfg).filter(
      (r) => r.slotKey === TWIN_MODEL_EFFECT_BINDING_KEY,
    )
    expect(rows.map((r) => r.label)).toEqual([
      '模型特效 · 风机频率 (Hz)',
      '模型特效 · 故障状态',
    ])
    expect(twinRowsOfModel(cfg)).toEqual({
      [TWIN_MODEL_EFFECT_BINDING_KEY]: [0, 1],
    })

    const orphan = normalizeTwinConfig({
      model: { asset: '', effect: { enabled: true, effectId: 'fx-1' } },
    })
    expect(collectTwinConfigIssues(orphan).map((i) => i.kind)).toContain(
      'model-effect-orphan',
    )

    const missingId = normalizeTwinConfig({
      model: {
        asset: 'asset:1',
        effect: { enabled: true, effectId: '', variables: [{ key: 'a' }] },
      },
    })
    expect(collectTwinConfigIssues(missingId).map((i) => i.kind)).toEqual(
      expect.arrayContaining([
        'model-effect-missing-id',
        'model-effect-orphan-vars',
      ]),
    )

    const dupCfg = normalizeTwinConfig({
      model: {
        asset: 'asset:1',
        effect: { enabled: true, effectId: 'fx-1', variables: [{ key: 'a' }] },
      },
    })
    const firstVar = dupCfg.model.effect.variables[0]
    if (firstVar !== undefined)
      dupCfg.model.effect.variables.push({ ...firstVar })
    expect(collectTwinConfigIssues(dupCfg).map((i) => i.kind)).toContain(
      'model-effect-duplicate-var',
    )

    const legend = collectSceneLegend(
      [],
      [],
      [
        { group: '模型特效', label: '制冷满载', token: null, color: '#00d8ff' },
        { group: '模型特效', label: '制冷满载', token: null, color: '#00d8ff' },
      ],
    )
    expect(legend).toEqual([
      { group: '模型特效', label: '制冷满载', token: null, color: '#00d8ff' },
    ])
  })
})

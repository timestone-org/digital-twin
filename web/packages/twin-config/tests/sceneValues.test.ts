/** @fileoverview 场景各通道实时值缝合顺序、槽位状态与陈旧标记透传测试。 */
import { describe, expect, it } from 'vitest'

import {
  TWIN_ANCHOR_BINDING_KEY,
  TWIN_ARROW_BINDING_KEY,
  TWIN_FLOW_BINDING_KEY,
  TWIN_PANEL_BINDING_KEY,
  TWIN_PART_FIELD_BINDING_KEY,
} from '../src/constants'
import { normalizeTwinConfig } from '../src/normalize'
import { twinSceneValues } from '../src/sceneValues'

// 包含多字段信息牌与部件详情的场景测试配置
const CONFIG = normalizeTwinConfig({
  anchors: [{ id: 'a1' }, { id: 'a2' }],
  panels: [
    {
      id: 'p1',
      fields: [
        { key: 'temp', label: '温度' },
        { key: 'flow', label: '流量' },
      ],
    },
    { id: 'p2', fields: [{ key: 'load', label: '负荷' }] },
  ],
  arrows: [{ id: 'ar1' }],
  flows: [{ id: 'f1' }],
  parts: [
    {
      id: 'h1',
      detail: {
        fields: [
          { key: 'x', label: 'X' },
          { key: 'y', label: 'Y' },
        ],
      },
    },
    { id: 'h2', detail: { fields: [{ key: 'z', label: 'Z' }] } },
  ],
})

/**
 * 将数值数组转换为标准值对象列表。
 *
 * @param values 数值列表。
 */
function rowsOf(values: readonly number[]): { value: number }[] {
  return values.map((value) => ({ value }))
}

/** 场景多通道实时值缝合测试。 */
describe('缝合六路', () => {
  /** 验证锚点与箭头按文档顺序对齐实体标识。 */
  it('锚点、箭头按文档序对齐到实体 id', () => {
    const live = twinSceneValues(CONFIG, {
      [TWIN_ANCHOR_BINDING_KEY]: rowsOf([1, 2]),
      [TWIN_ARROW_BINDING_KEY]: rowsOf([7]),
    })

    expect(live.anchors).toEqual({ a1: { value: 1 }, a2: { value: 2 } })
    expect(live.arrows).toEqual({ ar1: { value: 7 } })
  })

  /** 验证信息牌读值按扁平化字段顺序对齐。 */
  it('信息牌按扁平化后的字段序对齐，第三行落在第二张牌上', () => {
    const live = twinSceneValues(CONFIG, {
      [TWIN_PANEL_BINDING_KEY]: rowsOf([10, 20, 30]),
    })

    expect(live.panels).toEqual({
      'p1::temp': { value: 10 },
      'p1::flow': { value: 20 },
      'p2::load': { value: 30 },
    })
  })

  /** 验证部件详情读值按扁平化字段顺序对齐。 */
  it('部件详情字段同理，也按扁平化后的字段序对齐', () => {
    const live = twinSceneValues(CONFIG, {
      [TWIN_PART_FIELD_BINDING_KEY]: rowsOf([1, 2, 3]),
    })

    expect(live.partFields).toEqual({
      'h1::x': { value: 1 },
      'h1::y': { value: 2 },
      'h2::z': { value: 3 },
    })
  })

  /** 验证能量流任意子槽有值即生成对应条目。 */
  it('能量流的两个子槽只要有一个有值就产出条目', () => {
    const live = twinSceneValues(CONFIG, {
      [TWIN_FLOW_BINDING_KEY]: [{ intensity: 0.5 }],
    })

    expect(live.flows.f1?.intensity).toBe(0.5)
  })

  /** 验证无输入时各通道均返回空映射表。 */
  it('一个槽都没喂时六路都是空表，不是一堆 undefined 条目', () => {
    const live = twinSceneValues(CONFIG, {})

    expect(live).toEqual({
      parts: {},
      effectParts: {},
      anchors: {},
      arrows: {},
      panels: {},
      flows: {},
      partFields: {},
    })
  })

  /** 验证超出配置数量的多余行被忽略。 */
  it('喂多出来的行不会凭空造出实体', () => {
    const live = twinSceneValues(CONFIG, {
      [TWIN_ANCHOR_BINDING_KEY]: rowsOf([1, 2, 3, 4]),
    })

    expect(Object.keys(live.anchors)).toEqual(['a1', 'a2'])
  })
})

/** 槽位状态与陈旧标记透传测试。 */
describe('运行态槽位状态与陈旧透传', () => {
  const WITH_TINT = normalizeTwinConfig({
    parts: [
      {
        id: 'pt1',
        tint: { stops: [{ match: 'equals', equals: '1', color: '#00ff00' }] },
        detail: {
          fields: [
            { key: 'temp', label: '温度' },
            { key: 'staticInfo', label: '铭牌' },
          ],
        },
      },
    ],
    anchors: [{ id: 'a1' }, { id: 'a2' }],
    arrows: [{ id: 'ar1' }, { id: 'ar2' }],
    panels: [
      {
        id: 'p1',
        fields: [
          { key: 'live', label: '实时' },
          { key: 'unbound', label: '静态' },
        ],
      },
    ],
    flows: [{ id: 'f1' }, { id: 'f2' }],
  })

  /** 验证等待或错误槽位保留状态条目且未绑定项缺席。 */
  it('已绑定但 pending 或 error 的槽保留条目与状态，未绑定元素保持缺席', () => {
    const live = twinSceneValues(
      WITH_TINT,
      {
        partFieldValues: [{ value: null }],
        arrowValues: [{ value: 99 }],
      },
      {
        connectionState: 'open',
        slots: {
          'partValues[0].value': { state: 'pending' },
          'anchorValues[0].value': { state: 'error', message: '点位不存在' },
          'arrowValues[0].value': { state: 'error', message: '读取失败' },
          'panelValues[0].value': { state: 'pending' },
          'flowValues[0].intensity': { state: 'pending' },
          'partFieldValues[0].value': { state: 'error', message: '成环' },
        },
      },
    )

    expect(live.parts).toEqual({
      pt1: { value: undefined, state: 'pending' },
    })
    expect(live.anchors).toEqual({
      a1: { value: undefined, state: 'error' },
    })
    expect(live.arrows).toEqual({
      ar1: { value: undefined, state: 'error' },
    })
    expect(live.panels).toEqual({
      'p1::live': { value: undefined, state: 'pending' },
    })
    expect(live.flows).toEqual({
      f1: { intensity: undefined, active: undefined, state: 'pending' },
    })
    expect(live.partFields).toEqual({
      'pt1::temp': { value: undefined, state: 'error' },
    })
    expect(live.anchors.a2).toBeUndefined()
    expect(live.arrows.ar2).toBeUndefined()
    expect(live.panels['p1::unbound']).toBeUndefined()
    expect(live.flows.f2).toBeUndefined()
    expect(live.partFields['pt1::staticInfo']).toBeUndefined()
  })

  /** 验证断线或陈旧槽位透传陈旧标记且非实时值不受断线影响。 */
  it('槽位陈旧或实时通道断开时保留最后已知值并标 isStale，常量与非实时台账不受断线影响', () => {
    const live = twinSceneValues(
      WITH_TINT,
      {
        partValues: [{ value: 1 }],
        anchorValues: [{ value: 25.5 }, { value: 18 }],
        arrowValues: [{ value: 3.2 }, { value: 1.5 }],
        panelValues: [{ value: 42 }, { value: 100 }],
        flowValues: [
          { intensity: 0.8, active: true },
          { intensity: 0.5, active: true },
        ],
        partFieldValues: [{ value: 66 }, { value: 77 }],
      },
      {
        connectionState: 'reconnecting',
        slots: {
          'partValues[0].value': { state: 'ok', timestampMs: 1000 },
          'anchorValues[0].value': { state: 'ok', timestampMs: 1000 },
          'anchorValues[1].value': { state: 'ok' },
          'arrowValues[0].value': { state: 'ok', isStale: true },
          'arrowValues[1].value': {
            state: 'ok',
            timestampMs: 1000,
            dependsOnRealtime: false,
          },
          'panelValues[0].value': { state: 'ok', timestampMs: 1000 },
          'panelValues[1].value': {
            state: 'ok',
            timestampMs: 1000,
            dependsOnRealtime: false,
            isStale: true,
          },
          'flowValues[0].intensity': { state: 'ok', timestampMs: 1000 },
          'flowValues[1].intensity': { state: 'ok' },
          'partFieldValues[0].value': { state: 'ok', timestampMs: 1000 },
          'partFieldValues[1].value': { state: 'ok' },
        },
      },
    )

    expect(live.parts.pt1).toEqual({ value: 1, state: 'ok', isStale: true })
    expect(live.anchors.a1).toEqual({ value: 25.5, state: 'ok', isStale: true })
    expect(live.anchors.a2).toEqual({ value: 18, state: 'ok' })
    expect(live.arrows.ar1).toEqual({ value: 3.2, state: 'ok', isStale: true })
    expect(live.arrows.ar2).toEqual({ value: 1.5, state: 'ok' })
    expect(live.panels['p1::live']).toEqual({
      value: 42,
      state: 'ok',
      isStale: true,
    })
    expect(live.panels['p1::unbound']).toEqual({
      value: 100,
      state: 'ok',
      isStale: true,
    })
    expect(live.flows.f1).toEqual({
      intensity: 0.8,
      active: true,
      state: 'ok',
      isStale: true,
    })
    expect(live.flows.f2).toEqual({
      intensity: 0.5,
      active: true,
      state: 'ok',
    })
    expect(live.partFields['pt1::temp']).toEqual({
      value: 66,
      state: 'ok',
      isStale: true,
    })
    expect(live.partFields['pt1::staticInfo']).toEqual({
      value: 77,
      state: 'ok',
    })
  })

  /** 验证空值正常槽位保留条目及断线直传值标为陈旧。 */
  it('已绑定的 ok 槽位收到空值或非有限数时仍保留条目，无 slots 但断连时直传值也标陈旧', () => {
    const boundEmpty = twinSceneValues(
      WITH_TINT,
      {
        panelValues: [{ value: Number.NaN }],
        arrowValues: [{ value: null }],
      },
      {
        connectionState: 'open',
        slots: {
          'panelValues[0].value': { state: 'ok', timestampMs: 1000 },
          'arrowValues[0].value': { state: 'ok', timestampMs: 1000 },
        },
      },
    )
    expect(boundEmpty.panels['p1::live']).toEqual({
      value: undefined,
      state: 'ok',
    })
    expect(boundEmpty.arrows.ar1).toEqual({ value: null, state: 'ok' })

    const rawDisconnected = twinSceneValues(
      WITH_TINT,
      {
        panelValues: [{ value: 12 }],
        flowValues: [{ intensity: 0.6, active: true }],
      },
      { connectionState: 'closed' },
    )
    expect(rawDisconnected.panels['p1::live']).toEqual({
      value: 12,
      isStale: true,
    })
    expect(rawDisconnected.flows.f1).toEqual({
      intensity: 0.6,
      active: true,
      isStale: true,
    })
  })

  /** 验证能量流子槽错误优先级与陈旧聚合语义。 */
  it('能量流任一子槽错误压过等待与正常，单子槽陈旧标记整条流陈旧', () => {
    const live = twinSceneValues(
      WITH_TINT,
      {
        flowValues: [
          { intensity: 0.9, active: true },
          { intensity: 0.4, active: true },
        ],
      },
      {
        connectionState: 'open',
        slots: {
          'flowValues[0].intensity': { state: 'ok', timestampMs: 1000 },
          'flowValues[0].active': { state: 'error', message: '断线' },
          'flowValues[1].intensity': { state: 'ok', isStale: true },
          'flowValues[1].active': { state: 'ok', timestampMs: 1000 },
        },
      },
    )

    expect(live.flows.f1).toEqual({
      intensity: 0.9,
      active: undefined,
      state: 'error',
    })
    expect(live.flows.f2).toEqual({
      intensity: 0.4,
      active: true,
      state: 'ok',
      isStale: true,
    })
  })
})

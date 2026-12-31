/** @fileoverview 实时值各通道缺失属性补齐为稳定空引用的契约测试。 */
import {
  EMPTY_ANCHOR_VALUES,
  EMPTY_ARROW_VALUES,
  EMPTY_FLOW_VALUES,
  EMPTY_PANEL_VALUES,
  EMPTY_PART_VALUES,
  EMPTY_PART_EFFECT_VALUES,
} from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import { partFieldValuesOf, sceneValuesOf } from '../src/sceneValueProps'

/** 验证缺失的实时值通道均回退到同一批稳定空引用。 */
describe('实时值 prop 的补齐', () => {
  /** 验证未传入任何实时值时各通道使用对应默认空引用。 */
  it('一路都没给时六路各自是那一份稳定空引用', () => {
    expect(sceneValuesOf({})).toEqual({
      parts: EMPTY_PART_VALUES,
      effectParts: EMPTY_PART_EFFECT_VALUES,
      anchors: EMPTY_ANCHOR_VALUES,
      arrows: EMPTY_ARROW_VALUES,
      panels: EMPTY_PANEL_VALUES,
      flows: EMPTY_FLOW_VALUES,
    })
  })

  /** 验证重复调用时返回相同的空引用实例。 */
  it('两次调用给回同一批空引用，不每次新建对象', () => {
    expect(sceneValuesOf({}).parts).toBe(sceneValuesOf({}).parts)
    expect(sceneValuesOf({}).effectParts).toBe(sceneValuesOf({}).effectParts)
  })

  /** 验证已提供的实时值通道保持原引用透传。 */
  it('给了的那一路原样带过去', () => {
    const parts = { p1: { value: 3 } }

    expect(sceneValuesOf({ values: { parts } }).parts).toBe(parts)
  })

  /** 验证显式传入的空对象不会被默认空引用替换。 */
  it('空表也算给过：不拿空引用顶掉它', () => {
    const empty = {}

    expect(sceneValuesOf({ values: { anchors: empty } }).anchors).toBe(empty)
  })
})

/** 验证部件详情字段实时值的缺省补齐与透传行为。 */
describe('详情字段那一路', () => {
  /** 验证未传入详情字段值时返回稳定空引用。 */
  it('缺席时给同一个空引用', () => {
    expect(partFieldValuesOf({})).toBe(partFieldValuesOf({ values: {} }))
  })

  /** 验证已传入详情字段值时保持原引用透传。 */
  it('给了的原样带过去', () => {
    const fields = { 'p1::temp': { value: 7 } }

    expect(partFieldValuesOf({ values: { partFields: fields } })).toBe(fields)
  })
})

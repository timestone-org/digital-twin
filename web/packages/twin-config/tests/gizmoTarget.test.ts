/** @fileoverview 坐标轴操作手柄目标解析规则测试。 */
import { describe, expect, it } from 'vitest'

import { gizmoTargetOf } from '../src/gizmoTarget'
import { normalizeTwinConfig } from '../src/normalize'
import type { TwinConfig } from '../src/types'

/**
 * 构造包含各类实体的测试孪生配置。
 * @param overrides 覆盖默认字段的配置片段
 */
function config(overrides: Record<string, unknown> = {}): TwinConfig {
  return normalizeTwinConfig({
    anchors: [{ id: 'a1', name: '出口', position: [1, 2, 3] }],
    arrows: [{ id: 'r1', position: [4, 5, 6], direction: [0, 0, 1] }],
    panels: [{ id: 'n1', position: [7, 8, 9] }],
    parts: [{ id: 'p1', name: '泵', nodes: ['pump'] }],
    cameras: [{ id: 'c1', position: [1, 1, 1], target: [0, 0, 0] }],
    flows: [{ id: 'f1' }],
    ...overrides,
  })
}

/** 验证支持手柄操作的实体返回正确的位置与姿态。 */
describe('给手柄的三类', () => {
  /** 验证锚点返回位置且不含姿态信息。 */
  it('锚点：给出位置，没有姿态', () => {
    const target = gizmoTargetOf(config(), { kind: 'anchors', id: 'a1' })

    expect(target).toEqual({
      kind: 'anchors',
      id: 'a1',
      position: [1, 2, 3],
      direction: null,
      rotation: null,
    })
  })

  /** 验证箭头返回位置与朝向向量。 */
  it('箭头：位置与朝向都给，朝向要能转', () => {
    const target = gizmoTargetOf(config(), { kind: 'arrows', id: 'r1' })

    expect(target?.position).toEqual([4, 5, 6])
    expect(target?.direction).toEqual([0, 0, 1])
    expect(target?.rotation).toBeNull()
  })

  /** 验证未锚定的信息牌返回位置与旋转角度。 */
  it('没锚定的信息牌：位置与旋转都给', () => {
    const settings = config({
      panels: [{ id: 'n1', position: [7, 8, 9], rotation: [0, 45, 0] }],
    })
    const target = gizmoTargetOf(settings, { kind: 'panels', id: 'n1' })

    expect(target?.position).toEqual([7, 8, 9])
    expect(target?.direction).toBeNull()
    expect(target?.rotation).toEqual([0, 45, 0])
  })
})

/** 验证不支持手柄操作或无效选中态的返回规则。 */
describe('不给手柄的情况', () => {
  /** 验证锚定到有效锚点的信息牌不返回手柄目标。 */
  it('信息牌锚定到一个存在的锚点时不给', () => {
    const settings = config({
      panels: [{ id: 'n1', position: [7, 8, 9], anchorId: 'a1' }],
    })

    expect(gizmoTargetOf(settings, { kind: 'panels', id: 'n1' })).toBeNull()
  })

  /** 验证锚定目标缺失的信息牌仍返回自身坐标作为手柄目标。 */
  it('信息牌锚定的锚点已被删时照给', () => {
    const settings = config({
      panels: [{ id: 'n1', position: [7, 8, 9], anchorId: 'ghost' }],
    })

    expect(
      gizmoTargetOf(settings, { kind: 'panels', id: 'n1' })?.position,
    ).toEqual([7, 8, 9])
  })

  /** 验证部件不返回手柄目标。 */
  it('部件靠模型节点定位，没有自己的位置', () => {
    expect(gizmoTargetOf(config(), { kind: 'parts', id: 'p1' })).toBeNull()
  })

  /** 验证视点不返回手柄目标。 */
  it('视点的位置由「取当前机位」写，不给拖', () => {
    expect(gizmoTargetOf(config(), { kind: 'cameras', id: 'c1' })).toBeNull()
  })

  /** 验证能量流不返回手柄目标。 */
  it('能流走途经锚点，没有自己的位置', () => {
    expect(gizmoTargetOf(config(), { kind: 'flows', id: 'f1' })).toBeNull()
  })

  /** 验证单例配置段不返回手柄目标。 */
  it('三个单例段没有 id，一律不给', () => {
    expect(gizmoTargetOf(config(), { kind: 'model' })).toBeNull()
    expect(gizmoTargetOf(config(), { kind: 'viewpoints' })).toBeNull()
    expect(gizmoTargetOf(config(), { kind: 'roam' })).toBeNull()
  })

  /** 验证空选中态不返回手柄目标。 */
  it('没有选中时不给', () => {
    expect(gizmoTargetOf(config(), null)).toBeNull()
  })

  /** 验证不存在的实体标识不返回手柄目标。 */
  it('id 指向一个已删实体时不给，不摆一个悬空的手柄', () => {
    expect(gizmoTargetOf(config(), { kind: 'anchors', id: 'ghost' })).toBeNull()
    expect(gizmoTargetOf(config(), { kind: 'arrows', id: 'ghost' })).toBeNull()
    expect(gizmoTargetOf(config(), { kind: 'panels', id: 'ghost' })).toBeNull()
  })
})

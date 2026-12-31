/** @fileoverview 部件层级关系查询、防环处理及层级相关配置诊断测试。 */
import { describe, expect, it } from 'vitest'

import { collectTwinConfigIssues } from '../src/issues'
import { normalizeTwinConfig } from '../src/normalize'
import {
  hasFieldedDescendant,
  partAncestors,
  partAssembly,
  partChildren,
  partDetailReachable,
  partOnParentCycle,
} from '../src/partTree'
import type { TwinConfig, TwinPart } from '../src/types'

/**
 * 将原始配置对象归一化为孪生配置。
 *
 * @param raw 原始配置对象。
 */
function configOf(raw: Record<string, unknown>): TwinConfig {
  return normalizeTwinConfig(raw)
}

/**
 * 将原始部件数组归一化为部件列表。
 *
 * @param raw 原始部件配置数组。
 */
function partsOf(raw: Record<string, unknown>[]): TwinPart[] {
  return configOf({ parts: raw }).parts
}

// 多级机组层级测试夹具
const UNIT = partsOf([
  { id: 'unit', name: '机组' },
  { id: 'air', name: '压缩主机', parentId: 'unit' },
  { id: 'rotor', name: '转子', parentId: 'air' },
  { id: 'seal', name: '密封', parentId: 'air' },
  { id: 'motor', name: '电机', parentId: 'unit' },
  { id: 'tank', name: '储气罐', parentId: 'unit' },
])

/** 直接子件查询测试。 */
describe('直接子件', () => {
  /** 验证子件按文档顺序返回且空父标识返回顶层部件。 */
  it('按文档序给出，空串给全部顶层部件', () => {
    expect(partChildren(UNIT, 'unit').map((part) => part.id)).toEqual([
      'air',
      'motor',
      'tank',
    ])
    expect(partChildren(UNIT, '').map((part) => part.id)).toEqual(['unit'])
  })

  /** 验证悬空父引用部件归类为顶层部件。 */
  it('上级指到不存在的部件时算顶层，不是凭空多一层', () => {
    const parts = partsOf([{ id: 'a', parentId: 'ghost' }])

    expect(partChildren(parts, '').map((part) => part.id)).toEqual(['a'])
    expect(partChildren(parts, 'ghost')).toEqual([])
  })

  /** 验证自指部件归类为顶层部件。 */
  it('上级指向自己时算顶层，而不是自己当自己的子件', () => {
    const parts = partsOf([{ id: 'a', parentId: 'a' }])

    expect(partChildren(parts, '').map((part) => part.id)).toEqual(['a'])
    expect(partChildren(parts, 'a')).toEqual([])
  })
})

/** 装配清单展开测试。 */
describe('装配清单', () => {
  /** 验证装配清单按深度优先顺序展开。 */
  it('深度优先、同层按文档序，第一项是打开的那个部件自己', () => {
    expect(
      partAssembly(UNIT, 'unit').map((node) => [node.part.id, node.depth]),
    ).toEqual([
      ['unit', 0],
      ['air', 1],
      ['rotor', 2],
      ['seal', 2],
      ['motor', 1],
      ['tank', 1],
    ])
  })

  /** 验证同层末项的末位标记准确性。 */
  it('同层最后一个带 isLast，连接轨据它把竖线收成半截', () => {
    const flags = partAssembly(UNIT, 'unit').map((node) => [
      node.part.id,
      node.isLast,
    ])

    expect(flags).toEqual([
      ['unit', true],
      ['air', false],
      ['rotor', false],
      ['seal', true],
      ['motor', false],
      ['tank', true],
    ])
  })

  /** 验证从中间节点展开仅包含其子树。 */
  it('从中间那一层打开时只列它自己这棵子树', () => {
    expect(partAssembly(UNIT, 'air').map((node) => node.part.id)).toEqual([
      'air',
      'rotor',
      'seal',
    ])
  })

  /** 验证未知部件标识返回空装配清单。 */
  it('部件不存在时给空数组', () => {
    expect(partAssembly(UNIT, 'ghost')).toEqual([])
  })

  /** 验证成环层级在重复节点处截断。 */
  it('成环时断在重复那一环，既不栈溢出也不重复列一遍', () => {
    const parts = partsOf([
      { id: 'a', parentId: 'b' },
      { id: 'b', parentId: 'a' },
    ])

    expect(partAssembly(parts, 'a').map((node) => node.part.id)).toEqual([
      'a',
      'b',
    ])
  })
})

/** 祖先链查询测试。 */
describe('祖先链', () => {
  /** 验证祖先链按由近及远顺序返回。 */
  it('由近及远', () => {
    expect(partAncestors(UNIT, 'rotor').map((part) => part.id)).toEqual([
      'air',
      'unit',
    ])
    expect(partAncestors(UNIT, 'unit')).toEqual([])
  })

  /** 验证悬空父引用处终止祖先链收集。 */
  it('撞上悬空 id 就地收住', () => {
    const parts = partsOf([
      { id: 'a', parentId: 'ghost' },
      { id: 'b', parentId: 'a' },
    ])

    expect(partAncestors(parts, 'b').map((part) => part.id)).toEqual(['a'])
  })

  /** 验证自指部件不返回祖先。 */
  it('自指不产出祖先', () => {
    expect(partAncestors(partsOf([{ id: 'a', parentId: 'a' }]), 'a')).toEqual(
      [],
    )
  })
})

/** 父子层级成环判定测试。 */
describe('成环判定', () => {
  /** 验证自指部件判定为成环。 */
  it('直接指向自己算成环', () => {
    expect(partOnParentCycle(partsOf([{ id: 'a', parentId: 'a' }]), 'a')).toBe(
      true,
    )
  })

  /** 验证环路上所有部件均判定为成环。 */
  it('绕一圈回到自己算成环，环上每一个都算', () => {
    const parts = partsOf([
      { id: 'a', parentId: 'b' },
      { id: 'b', parentId: 'a' },
    ])

    expect(partOnParentCycle(parts, 'a')).toBe(true)
    expect(partOnParentCycle(parts, 'b')).toBe(true)
  })

  /** 验证正常层级与悬空父引用不判定为成环。 */
  it('正常层级与悬空上级都不算成环', () => {
    expect(partOnParentCycle(UNIT, 'rotor')).toBe(false)
    expect(
      partOnParentCycle(partsOf([{ id: 'a', parentId: 'ghost' }]), 'a'),
    ).toBe(false)
  })
})

/** 部件详情可达性判定测试。 */
describe('详情可达性', () => {
  const TREE = partsOf([
    { id: 'unit', click: { near: 'detail' } },
    { id: 'air', parentId: 'unit' },
    { id: 'rotor', parentId: 'air' },
    { id: 'lonely' },
  ])

  /** 验证自身启用弹窗的部件详情可达。 */
  it('自己弹得出来就算可达', () => {
    expect(partDetailReachable(TREE, 'unit')).toBe(true)
  })

  /** 验证祖先启用弹窗的子部件详情可达。 */
  it('祖先弹得出来就算可达——子件是从父件的装配栏里带出来看的', () => {
    expect(partDetailReachable(TREE, 'air')).toBe(true)
    expect(partDetailReachable(TREE, 'rotor')).toBe(true)
  })

  /** 验证自身及祖先均不可弹窗时详情不可达。 */
  it('自己不弹、也没有弹得出来的上级就是不可达', () => {
    expect(partDetailReachable(TREE, 'lonely')).toBe(false)
  })
})

/** 后代详情字段存在性测试。 */
describe('后代取不取数', () => {
  /** 验证后代含详情字段时返回真。 */
  it('后代里有配了字段的就算有', () => {
    const parts = partsOf([
      { id: 'unit' },
      { id: 'air', parentId: 'unit', detail: { fields: [{ key: 'a' }] } },
    ])

    expect(hasFieldedDescendant(parts, 'unit')).toBe(true)
  })

  /** 验证仅自身含详情字段时不视为有后代字段。 */
  it('只有自己配了字段不算——那不是纯容器', () => {
    const parts = partsOf([
      { id: 'unit', detail: { fields: [{ key: 'a' }] } },
      { id: 'air', parentId: 'unit' },
    ])

    expect(hasFieldedDescendant(parts, 'unit')).toBe(false)
  })
})

/** 部件层级配置诊断测试。 */
describe('层级诊断', () => {
  /** 验证悬空父引用触发悬空诊断。 */
  it('上级指到不存在的部件时报出来，否则它安静地变回顶层', () => {
    const issues = collectTwinConfigIssues(
      configOf({ parts: [{ id: 'a', parentId: 'ghost' }] }),
    )

    expect(issues).toEqual([
      expect.objectContaining({
        kind: 'dangling-part-parent',
        entityId: 'a',
        path: 'parts[0].parentId',
      }),
    ])
  })

  /** 验证自指部件仅触发成环诊断。 */
  it('上级指向自己时报成环，且不当成悬空', () => {
    const issues = collectTwinConfigIssues(
      configOf({ parts: [{ id: 'a', parentId: 'a' }] }),
    )

    expect(issues).toEqual([
      expect.objectContaining({ kind: 'part-parent-cycle', entityId: 'a' }),
    ])
  })

  /** 验证多节点环路逐个触发成环诊断。 */
  it('绕一圈回到自己时环上每一个都报', () => {
    const issues = collectTwinConfigIssues(
      configOf({
        parts: [
          { id: 'a', parentId: 'b' },
          { id: 'b', parentId: 'a' },
        ],
      }),
    )

    expect(issues.map((issue) => [issue.kind, issue.entityId])).toEqual([
      ['part-parent-cycle', 'a'],
      ['part-parent-cycle', 'b'],
    ])
  })

  /** 验证超出层级深度上限时触发深度诊断。 */
  it('压过五层时报太深', () => {
    const issues = collectTwinConfigIssues(
      configOf({
        parts: [
          { id: 'l0' },
          { id: 'l1', parentId: 'l0' },
          { id: 'l2', parentId: 'l1' },
          { id: 'l3', parentId: 'l2' },
          { id: 'l4', parentId: 'l3' },
          { id: 'l5', parentId: 'l4' },
        ],
      }),
    )

    expect(issues).toEqual([
      expect.objectContaining({
        kind: 'part-parent-too-deep',
        entityId: 'l5',
        path: 'parts[5].parentId',
      }),
    ])
  })

  /** 验证父件可弹窗时子件字段不触发不可达诊断。 */
  it('子件配了字段、自己不弹窗，但上级弹得出来时不报「看不到」', () => {
    const issues = collectTwinConfigIssues(
      configOf({
        parts: [
          {
            id: 'unit',
            click: { near: 'detail' },
            detail: { fields: [{ key: 'a' }] },
          },
          {
            id: 'air',
            parentId: 'unit',
            detail: { fields: [{ key: 'b' }] },
          },
        ],
      }),
    )

    expect(issues).toEqual([])
  })

  /** 验证存在后代字段的容器父件不触发空详情诊断。 */
  it('纯容器父件自己不取数也不报「空卡片」——它靠子件的读数撑起弹窗', () => {
    const issues = collectTwinConfigIssues(
      configOf({
        parts: [
          { id: 'unit', click: { near: 'detail' } },
          {
            id: 'air',
            parentId: 'unit',
            detail: { fields: [{ key: 'b' }] },
          },
        ],
      }),
    )

    expect(issues).toEqual([])
  })

  /** 验证自身及后代均无字段时触发空详情诊断。 */
  it('后代也一个字段都没有时照旧报「空卡片」', () => {
    const issues = collectTwinConfigIssues(
      configOf({
        parts: [
          { id: 'unit', click: { near: 'detail' } },
          { id: 'air', parentId: 'unit' },
        ],
      }),
    )

    expect(issues).toEqual([
      expect.objectContaining({ kind: 'part-detail-empty', entityId: 'unit' }),
    ])
  })
})

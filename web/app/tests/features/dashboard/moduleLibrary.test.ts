/** @fileoverview 模块库分组、搜索与能力判定的单元测试。 */
import { describe, expect, it } from 'vitest'
import type { ModuleManifest } from '@dt/contracts'

import {
  acceptsChildren,
  groupModules,
  isPinnedRegion,
} from '@/features/dashboard/moduleLibrary'

/**
 * 构造测试用模块清单。
 * @param over 需要覆盖的清单字段
 */
function manifest(over: Partial<ModuleManifest> = {}): ModuleManifest {
  return {
    type: 'demo',
    displayName: '演示',
    category: '演示',
    defaultSize: { width: 100, height: 100 },
    configSchema: [],
    bindings: [],
    component: () => Promise.resolve({ default: {} }),
    ...over,
  }
}

// 测试用模块清单集合
const ALL = [
  manifest({ type: 'b-card', displayName: '柱状卡片', category: '图表' }),
  manifest({ type: 'a-card', displayName: '折线卡片', category: '图表' }),
  manifest({
    type: 'head',
    displayName: '页头',
    category: '布局',
    keywords: ['yetou', 'header'],
  }),
]

/** 验证模块分组与排序行为。 */
describe('分组', () => {
  /** 验证按分类分组且组名与组内项目按中文拼音排序。 */
  it('按 category 分组，组与组内都按拼音定序', () => {
    const groups = groupModules(ALL)

    expect(groups.map((group) => group.category)).toEqual(['布局', '图表'])
    expect(groups[1]?.items.map((item) => item.type)).toEqual([
      'a-card',
      'b-card',
    ])
  })

  /** 验证空清单返回空分组。 */
  it('空清单给空分组', () => {
    expect(groupModules([])).toEqual([])
  })
})

/** 验证模块关键词搜索行为。 */
describe('搜索', () => {
  /** 验证按显示名匹配模块。 */
  it('命中显示名', () => {
    expect(
      groupModules(ALL, '折线').flatMap((group) =>
        group.items.map((item) => item.type),
      ),
    ).toEqual(['a-card'])
  })

  /** 验证按别名与类型标识进行大小写无关匹配。 */
  it('命中别名与类型 id，大小写无关', () => {
    expect(
      groupModules(ALL, 'YETOU').flatMap((group) =>
        group.items.map((item) => item.type),
      ),
    ).toEqual(['head'])
    expect(
      groupModules(ALL, 'b-card').flatMap((group) =>
        group.items.map((item) => item.type),
      ),
    ).toEqual(['b-card'])
  })

  /** 验证无匹配项时返回空分组。 */
  it('一个都不命中时给空分组', () => {
    expect(groupModules(ALL, '不存在的东西')).toEqual([])
  })
})

/** 验证模块能力判定仅依据清单声明字段。 */
describe('能力判定只读声明', () => {
  /** 验证容器接收子节点能力由 isContainer 决定。 */
  it('能接子节点看的是 isContainer', () => {
    expect(acceptsChildren(manifest({ isContainer: true }))).toBe(true)
    expect(acceptsChildren(manifest())).toBe(false)
    expect(acceptsChildren(undefined)).toBe(false)
  })

  /** 验证固定区域判定仅检查是否声明 region。 */
  it('钉位只判断有没有声明 region，不比具体取值', () => {
    expect(isPinnedRegion(manifest({ region: 'header' }))).toBe(true)
    expect(isPinnedRegion(manifest({ region: 'footer' }))).toBe(true)
    expect(isPinnedRegion(manifest())).toBe(false)
  })
})

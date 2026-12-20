/**
 * @fileoverview 验证选中节点面包屑路径的祖先链构建、别名优先级、缺失父节点兜底与环路保护。
 */
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import { selectionPathOf } from '@/pages/DashboardEditor/scripts/selectionBreadcrumb'

// 容器模块测试清单
const BOX: ModuleManifest = {
  type: 'box',
  displayName: '容器',
  category: '布局',
  isContainer: true,
  defaultSize: { width: 200, height: 200 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: {} }),
}

// 数值卡模块测试清单
const CARD: ModuleManifest = {
  ...BOX,
  type: 'card',
  displayName: '数值卡',
  isContainer: false,
}

/**
 * 按模块类型获取测试清单。
 * @param moduleType 模块类型标识
 */
function getManifest(moduleType: string): ModuleManifest | undefined {
  if (moduleType === 'box') return BOX
  if (moduleType === 'card') return CARD
  return undefined
}

/**
 * 构造测试用大屏节点数据。
 * @param id 节点标识
 * @param over 需要覆盖的节点字段
 */
function node(
  id: string,
  over: Partial<DashboardNodePayload> = {},
): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'card',
    x: 0,
    y: 0,
    w: 100,
    h: 50,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
    ...over,
  }
}

/** 验证选中路径计算逻辑。 */
describe('selectionPathOf', () => {
  /** 验证未选中节点时返回空路径。 */
  it('未选中节点返回空路径', () => {
    expect(selectionPathOf([node('a')], null, getManifest)).toEqual([])
  })

  /** 验证顶层节点返回自身并优先采用别名或清单名称。 */
  it('顶层节点只返回自身并使用别名或清单名', () => {
    const a = node('a', { configJson: { __label: '冷机主卡' } })
    expect(selectionPathOf([a], a, getManifest)).toEqual([
      { id: 'a', label: '冷机主卡' },
    ])
  })

  /** 验证嵌套节点按自顶向下顺序返回祖先链与自身。 */
  it('嵌套在多层容器内的节点按自顶向下顺序返回祖先链与自身', () => {
    const outer = node('outer', {
      moduleType: 'box',
      configJson: { __label: '左侧栏' },
    })
    const inner = node('inner', { moduleType: 'box', parentId: 'outer' })
    const leaf = node('leaf', { parentId: 'inner' })

    expect(selectionPathOf([outer, inner, leaf], leaf, getManifest)).toEqual([
      { id: 'outer', label: '左侧栏' },
      { id: 'inner', label: '容器' },
      { id: 'leaf', label: '数值卡' },
    ])
  })

  /** 验证父节点缺失或存在引用环时安全终止。 */
  it('父节点缺失或形成脏环时安全中止不死循环', () => {
    const orphan = node('orphan', { parentId: 'missing' })
    expect(selectionPathOf([orphan], orphan, getManifest)).toEqual([
      { id: 'orphan', label: '数值卡' },
    ])

    const a = node('a', { parentId: 'b', moduleType: 'box' })
    const b = node('b', { parentId: 'a', moduleType: 'box' })
    expect(selectionPathOf([a, b], a, getManifest)).toEqual([
      { id: 'b', label: '容器' },
      { id: 'a', label: '容器' },
    ])
  })
})

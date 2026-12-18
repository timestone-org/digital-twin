/**
 * @fileoverview 契约：右栏选中路径自顶向下串联父容器到当前节点，支持别名、缺失父节点兜底与环保护。
 */
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import { selectionPathOf } from '@/pages/DashboardEditor/scripts/selectionBreadcrumb'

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

const CARD: ModuleManifest = {
  ...BOX,
  type: 'card',
  displayName: '数值卡',
  isContainer: false,
}

function getManifest(moduleType: string): ModuleManifest | undefined {
  if (moduleType === 'box') return BOX
  if (moduleType === 'card') return CARD
  return undefined
}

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

describe('selectionPathOf', () => {
  it('未选中节点返回空路径', () => {
    expect(selectionPathOf([node('a')], null, getManifest)).toEqual([])
  })

  it('顶层节点只返回自身并使用别名或清单名', () => {
    const a = node('a', { configJson: { __label: '冷机主卡' } })
    expect(selectionPathOf([a], a, getManifest)).toEqual([
      { id: 'a', label: '冷机主卡' },
    ])
  })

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

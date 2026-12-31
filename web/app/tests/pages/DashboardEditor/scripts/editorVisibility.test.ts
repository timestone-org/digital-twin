/**
 * @fileoverview 验证大屏编辑态临时显隐独立于节点持久化初始可见属性。
 */
import type { DashboardNodePayload } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  toggleEditorNodeVisibility,
  withEditorNodeVisibility,
} from '@/pages/DashboardEditor/scripts/editorVisibility'

/**
 * 构造指定初始可见状态的测试节点。
 * @param id 节点标识
 * @param isVisible 初始可见状态
 */
function node(id: string, isVisible: boolean): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'demo',
    x: 0,
    y: 0,
    w: 100,
    h: 50,
    zIndex: 0,
    isVisible,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
  }
}

/** 验证图层编辑态临时显隐与切换行为。 */
describe('图层编辑态显隐', () => {
  /** 验证初始进入编辑态时忽略节点运行时隐藏状态并全部显示。 */
  it('进入编辑器时全部显示，不受初始可见影响', () => {
    const nodes = [node('hidden-at-runtime', false)]

    const editing = withEditorNodeVisibility(nodes, new Set())

    expect(editing[0]?.isVisible).toBe(true)
    expect(nodes[0]?.isVisible).toBe(false)
  })

  /** 验证切换目标节点显隐不影响原始持久化数据。 */
  it('点图层眼睛只隐藏目标，不改持久化节点', () => {
    const nodes = [node('a', true), node('b', false)]
    const hidden = toggleEditorNodeVisibility(new Set(), 'a')

    const editing = withEditorNodeVisibility(nodes, hidden)

    expect(editing.map((item) => item.isVisible)).toEqual([false, true])
    expect(nodes.map((item) => item.isVisible)).toEqual([true, false])
  })

  /** 验证再次切换同一节点恢复编辑态显示。 */
  it('再点一次恢复编辑态显示', () => {
    const hidden = toggleEditorNodeVisibility(
      toggleEditorNodeVisibility(new Set(), 'a'),
      'a',
    )

    expect(hidden.size).toBe(0)
  })
})

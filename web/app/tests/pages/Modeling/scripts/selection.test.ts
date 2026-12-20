/**
 * @fileoverview 选中状态：节点与边互斥、加选、以及图变小之后的剪枝。
 */
import { describe, expect, it } from 'vitest'

import { useCanvasSelection } from '@/pages/Modeling/Canvas/scripts/useCanvasSelection'
import { stateOf } from '@/pages/Modeling/Canvas/scripts/nodeState'

/** 验证画布选中态的互斥、切换、批量替换、剪枝与清空行为。 */
describe('画布上的选中', () => {
  /** 验证选中节点会清除此前选中的边。 */
  it('选一个节点会清掉先前选中的边', () => {
    const selection = useCanvasSelection()
    selection.select({ kind: 'edge', id: 'e1' })

    selection.select({ kind: 'node', id: 'n1' })

    expect(selection.selectedNodeIds.value).toEqual(['n1'])
    expect(selection.selectedEdgeIds.value).toEqual([])
  })

  /** 验证重复切换同一节点会取消其选中状态。 */
  it('加选同一个再点一次就取消它', () => {
    const selection = useCanvasSelection()

    selection.toggle({ kind: 'node', id: 'n1' })
    selection.toggle({ kind: 'node', id: 'n2' })
    selection.toggle({ kind: 'node', id: 'n1' })

    expect(selection.selectedNodeIds.value).toEqual(['n2'])
  })

  /** 验证批量框选会替换原有选中节点集合。 */
  it('框选整批替换掉原来的选中', () => {
    const selection = useCanvasSelection()
    selection.select({ kind: 'node', id: 'n9' })

    selection.selectNodes(['n1', 'n2'])

    expect(selection.selectedNodeIds.value).toEqual(['n1', 'n2'])
  })

  /** 验证剪枝会移除已不存在的选中项。 */
  it('删掉的东西要从选中集里剪掉，不留下选不中的幽灵', () => {
    const selection = useCanvasSelection()
    selection.selectNodes(['n1', 'n2'])

    selection.prune(['n2'], [])

    expect(selection.selectedNodeIds.value).toEqual(['n2'])
    expect(selection.hasSelection.value).toBe(true)
  })

  /** 验证清空操作后选中集合为空。 */
  it('清空之后什么都没选中', () => {
    const selection = useCanvasSelection()
    selection.selectNodes(['n1'])

    selection.clear()

    expect(selection.hasSelection.value).toBe(false)
    expect(selection.isNodeSelected('n1')).toBe(false)
  })
})

/** 验证后端运行状态到画布显示状态的映射规则。 */
describe('后端状态映射到画布四态', () => {
  /** 验证取消中状态映射为运行中。 */
  it('取消中仍然按「在跑」显示——那一步还没停下来', () => {
    expect(stateOf('cancelling')).toBe('running')
  })

  /** 验证已取消与已跳过均映射为跳过状态。 */
  it('已取消与被跳过在画布上是同一种观感', () => {
    expect(stateOf('cancelled')).toBe('skipped')
    expect(stateOf('skipped')).toBe('skipped')
  })

  /** 验证缺失与未知状态均映射为待运行状态。 */
  it('没跑过与认不出的状态都当「待运行」', () => {
    expect(stateOf(undefined)).toBe('idle')
    expect(stateOf('pending')).toBe('idle')
  })

  /** 验证成功与失败状态各自保持对应显示态。 */
  it('成功与失败各自成一档', () => {
    expect(stateOf('succeeded')).toBe('succeeded')
    expect(stateOf('failed')).toBe('failed')
  })
})

/** @fileoverview 验证画布图状态的载入、编辑、撤销重做与保存标记行为。 */
import type { ModelingGraph } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import { useModelingGraph } from '@/pages/Modeling/Canvas/scripts/useModelingGraph'

/** 构造包含两个节点与一条连线的初始图夹具。 */
function loaded(): ModelingGraph {
  return {
    format_version: '1',
    nodes: [
      {
        id: 'a',
        operator: 'src',
        alias: '',
        position: { left: 0, top: 0 },
        config: {},
      },
      {
        id: 'b',
        operator: 'mid',
        alias: '',
        position: { left: 100, top: 0 },
        config: {},
      },
    ],
    edges: [
      {
        id: 'a:out->b:in',
        from_node: 'a',
        from_port: 'out',
        to_node: 'b',
        to_port: 'in',
      },
    ],
  }
}

/** 验证画布图状态的编辑与历史栈行为。 */
describe('画布上的图状态', () => {
  /** 验证撤销至已发送快照后标记保存会清除脏状态，重做后恢复脏状态。 */
  it('保存响应期间撤销到已发送快照即干净，重做后仍脏', () => {
    const graph = useModelingGraph()
    graph.reset(loaded())
    graph.addNode('src', { left: 200, top: 0 })
    const sent = graph.graph.value
    graph.addNode('mid', { left: 300, top: 0 })
    graph.undo()
    graph.markSaved(sent)
    expect(graph.isDirty.value).toBe(false)
    graph.redo()
    expect(graph.isDirty.value).toBe(true)
  })

  /** 验证载入图数据不标记脏状态且不进入撤销栈。 */
  it('载图不算一次改动，也不进撤销栈', () => {
    const graph = useModelingGraph()

    graph.reset(loaded())

    expect(graph.isDirty.value).toBe(false)
    expect(graph.canUndo.value).toBe(false)
    expect(graph.nodeIds.value).toEqual(['a', 'b'])
  })

  /** 验证修改画布图状态不会影响外部传入的源对象。 */
  it('载进来的那份图不与外面共享，改画布改不到调用方手上那份', () => {
    const source = loaded()
    const graph = useModelingGraph()

    graph.reset(source)
    graph.moveNodes(new Map([['a', { left: 9, top: 9 }]]))

    expect(source.nodes[0]?.position).toEqual({ left: 0, top: 0 })
  })

  /** 验证新增节点保留传入的默认配置参数。 */
  it('新节点带着算子 schema 的默认参数落下来', () => {
    const graph = useModelingGraph()

    graph.addNode('src', { left: 0, top: 0 }, { row_limit: 100 })

    expect(graph.graph.value.nodes[0]?.config).toEqual({ row_limit: 100 })
  })

  /** 验证删除节点时同步移除其关联连线。 */
  it('删节点连同挂在它身上的边一起删', () => {
    const graph = useModelingGraph()
    graph.reset(loaded())

    graph.removeNodes(['a'])

    expect(graph.nodeIds.value).toEqual(['b'])
    expect(graph.edgeIds.value).toEqual([])
  })

  /** 验证撤销操作可恢复被删除的节点与连线。 */
  it('每个改动都能退回上一步', () => {
    const graph = useModelingGraph()
    graph.reset(loaded())

    graph.removeNodes(['a'])
    graph.undo()

    expect(graph.nodeIds.value).toEqual(['a', 'b'])
    expect(graph.edgeIds.value).toEqual(['a:out->b:in'])
  })

  /** 验证撤销栈为空时执行撤销保持图状态不变。 */
  it('撤销栈空着的时候按撤销不出事', () => {
    const graph = useModelingGraph()
    graph.reset(loaded())

    graph.undo()

    expect(graph.nodeIds.value).toEqual(['a', 'b'])
  })

  /** 验证调用保存标记后清除未保存改动状态。 */
  it('存盘之后「有未保存改动」清掉', () => {
    const graph = useModelingGraph()
    graph.reset(loaded())
    graph.removeEdges(['a:out->b:in'])

    expect(graph.isDirty.value).toBe(true)
    graph.markSaved()

    expect(graph.isDirty.value).toBe(false)
  })

  /** 验证更新节点配置仅影响目标节点。 */
  it('改参数只动那一个节点', () => {
    const graph = useModelingGraph()
    graph.reset(loaded())

    graph.setConfig('b', { fill: 'mean' })

    expect(graph.graph.value.nodes[1]?.config).toEqual({ fill: 'mean' })
    expect(graph.graph.value.nodes[0]?.config).toEqual({})
  })

  /** 验证批量移动节点作为单步记录入撤销栈。 */
  it('挪一批节点是一步撤销，不是每个节点一步', () => {
    const graph = useModelingGraph()
    graph.reset(loaded())

    graph.moveNodes(
      new Map([
        ['a', { left: 10, top: 10 }],
        ['b', { left: 20, top: 20 }],
      ]),
    )
    graph.undo()

    expect(graph.graph.value.nodes[0]?.position).toEqual({ left: 0, top: 0 })
    expect(graph.graph.value.nodes[1]?.position).toEqual({ left: 100, top: 0 })
  })

  /** 验证批量删除选中节点与连线作为单步记录入撤销栈。 */
  it('删一整份选中是**一步**撤销，不是节点一步、边一步', () => {
    const graph = useModelingGraph()
    graph.reset(loaded())

    graph.removeSelection(['a'], ['a:out->b:in'])
    graph.undo()

    expect(graph.nodeIds.value).toEqual(['a', 'b'])
    expect(graph.edgeIds.value).toEqual(['a:out->b:in'])
  })

  /** 验证空选区执行删除不产生撤销记录也不标记脏状态。 */
  it('什么都没选中时不入撤销栈，免得攒一堆按不出效果的空步', () => {
    const graph = useModelingGraph()
    graph.reset(loaded())

    graph.removeSelection([], [])

    expect(graph.canUndo.value).toBe(false)
    expect(graph.isDirty.value).toBe(false)
  })

  /** 验证新增节点原样保留指定坐标位置。 */
  it('落点原样落下，不在这里悄悄改', () => {
    const graph = useModelingGraph()

    graph.addNode('src', { left: 40, top: 40 })

    expect(graph.graph.value.nodes[0]?.position).toEqual({ left: 40, top: 40 })
  })

  /** 验证新增节点返回其生成的节点标识。 */
  it('落一个节点回它的 id，好把它选中', () => {
    const graph = useModelingGraph()

    const id = graph.addNode('src', { left: 0, top: 0 })

    expect(graph.graph.value.nodes[0]?.id).toBe(id)
  })

  /** 验证撤销后的改动可通过重做恢复。 */
  it('撤销之后能重做回来', () => {
    const graph = useModelingGraph()
    graph.addNode('src', { left: 0, top: 0 })

    graph.undo()
    expect(graph.graph.value.nodes).toHaveLength(0)
    graph.redo()

    expect(graph.graph.value.nodes).toHaveLength(1)
  })

  /** 验证产生新改动时清空现有重做栈。 */
  it('重做栈在新改动落下时清空', () => {
    const graph = useModelingGraph()
    graph.addNode('src', { left: 0, top: 0 })
    graph.undo()

    graph.addNode('mid', { left: 10, top: 10 })

    expect(graph.canRedo.value).toBe(false)
  })

  /** 验证修改节点别名仅更新目标节点。 */
  it('改显示名只动那一个节点', () => {
    const graph = useModelingGraph()
    const id = graph.addNode('src', { left: 0, top: 0 })

    graph.setAlias(id, '取数')

    expect(graph.graph.value.nodes[0]?.alias).toBe('取数')
  })
})

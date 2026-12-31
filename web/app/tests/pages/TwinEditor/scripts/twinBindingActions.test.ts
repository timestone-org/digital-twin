/** @fileoverview 验证绑定操作对文档绑定状态、标识保留、选点写入、删行重排及撤销合并的影响。 */
import type { BindingPayload } from '@dt/contracts'
import { normalizeTwinConfig } from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import { createTwinBindingActions } from '@/pages/TwinEditor/scripts/twinBindingActions'
import { createTwinDoc } from '@/pages/TwinEditor/scripts/twinDoc'

// 包含两个锚点的基础测试配置
const CONFIG = normalizeTwinConfig({
  anchors: [{ id: 'a1' }, { id: 'a2' }],
})

/**
 * 构造测试用的绑定记录。
 * @param fieldKey 绑定槽位键
 * @param over 需要覆盖的绑定字段
 */
function binding(fieldKey: string, over: Partial<BindingPayload> = {}) {
  return {
    id: fieldKey,
    nodeId: 'n1',
    fieldKey,
    sourceKind: 'opcua' as const,
    nodeKey: fieldKey,
    staticValueJson: null,
    computeJson: null,
    transformJson: null,
    detailJson: null,
    createdAt: '2026-08-15T00:00:00Z',
    updatedAt: '2026-08-15T00:00:00Z',
    ...over,
  }
}

/**
 * 初始化测试文档与对应的绑定动作实例。
 * @param bindings 初始绑定列表
 */
function setup(bindings: BindingPayload[] = []) {
  const doc = createTwinDoc({ config: CONFIG, bindings })
  return { doc, actions: createTwinBindingActions(doc, () => 'n1') }
}

/**
 * 查找指定槽位当前的绑定记录。
 * @param doc 文档实例
 * @param fieldKey 绑定槽位键
 */
function at(doc: ReturnType<typeof setup>['doc'], fieldKey: string) {
  return doc.bindings.value.find((item) => item.fieldKey === fieldKey)
}

/** 验证新增与解除绑定的归属、隔离性与撤销行为。 */
describe('绑与解绑', () => {
  /** 验证绑定空槽位时创建挂在当前节点下的常量绑定。 */
  it('绑一个空槽时建的绑定挂在当前节点上，来源默认常量', () => {
    const { doc, actions } = setup()

    actions.bind('anchorValues[0].value')

    expect(at(doc, 'anchorValues[0].value')).toMatchObject({
      nodeId: 'n1',
      sourceKind: 'static',
    })
  })

  /** 验证解绑仅移除指定槽位而保留其余绑定。 */
  it('解绑只删这一条，别的槽原样留着', () => {
    const { doc, actions } = setup([
      binding('anchorValues[0].value'),
      binding('anchorValues[1].value'),
    ])

    actions.drop('anchorValues[0].value')

    expect(doc.bindings.value.map((item) => item.fieldKey)).toEqual([
      'anchorValues[1].value',
    ])
  })

  /** 验证绑定写入可被撤销回上一状态。 */
  it('每一次写入都进撤销栈，撤一次退回上一份绑定', () => {
    const { doc, actions } = setup()

    actions.bind('anchorValues[0].value')
    doc.undo()

    expect(doc.bindings.value).toEqual([])
  })

  /** 验证仅修改绑定时不会改变配置对象引用。 */
  it('只动绑定不动配置：撤销之后配置还是同一份引用', () => {
    const { doc, actions } = setup()

    actions.bind('anchorValues[0].value')

    expect(doc.config.value).toBe(CONFIG)
  })
})

/** 验证覆盖写入既有绑定槽位时的标识保留与排序行为。 */
describe('重写一条绑定', () => {
  /** 验证覆盖同槽位绑定时沿用原有记录标识。 */
  it('同槽重写沿用旧 id，不重新生成', () => {
    const { doc, actions } = setup([binding('anchorValues[0].value')])

    actions.write(
      binding('anchorValues[0].value', {
        id: '换了一个 id',
        sourceKind: 'static',
      }),
    )

    expect(at(doc, 'anchorValues[0].value')).toMatchObject({
      id: 'anchorValues[0].value',
      sourceKind: 'static',
    })
  })

  /** 验证写入后绑定列表仍按槽位键与标识有序排列。 */
  it('写完仍按 (fieldKey, id) 排序，与服务端一致', () => {
    const { doc, actions } = setup([binding('anchorValues[1].value')])

    actions.bind('anchorValues[0].value')

    expect(doc.bindings.value.map((item) => item.fieldKey)).toEqual([
      'anchorValues[0].value',
      'anchorValues[1].value',
    ])
  })
})

/** 验证将选点结果写入不同类型绑定记录时的字段更新行为。 */
describe('写挑到的点位', () => {
  /** 验证实时点位选择结果写入节点键字段。 */
  it('实时点位写进 nodeKey', () => {
    const { doc, actions } = setup([binding('anchorValues[0].value')])

    actions.applyPickedPoint('anchorValues[0].value', 'ns=2;s=T1')

    expect(at(doc, 'anchorValues[0].value')?.nodeKey).toBe('ns=2;s=T1')
  })

  /** 验证历史序列选点写入详情字段并保留已有相对时间窗。 */
  it('历史序列写进 detailJson，并保留已配的相对窗', () => {
    const { doc, actions } = setup([
      binding('anchorValues[0].value', {
        sourceKind: 'archive',
        detailJson: { nodeKey: '', range: { lastWindow: '7d' } },
      }),
    ])

    actions.applyPickedPoint('anchorValues[0].value', 'ns=2;s=T1')

    expect(at(doc, 'anchorValues[0].value')?.detailJson).toEqual({
      nodeKey: 'ns=2;s=T1',
      range: { lastWindow: '7d' },
    })
  })

  /** 验证历史序列尚未配置相对时间窗时填入默认最近一小时。 */
  it('历史序列还没配过相对窗时给缺省最近一小时', () => {
    const { doc, actions } = setup([
      binding('anchorValues[0].value', { sourceKind: 'archive' }),
    ])

    actions.applyPickedPoint('anchorValues[0].value', 'ns=2;s=T1')

    expect(at(doc, 'anchorValues[0].value')?.detailJson).toEqual({
      nodeKey: 'ns=2;s=T1',
      range: { lastWindow: '1h' },
    })
  })

  /** 验证目标槽位尚无绑定时写入选点不产生副作用。 */
  it('槽上还没有绑定时什么都不做，不凭空造一条', () => {
    const { doc, actions } = setup()

    actions.applyPickedPoint('anchorValues[0].value', 'ns=2;s=T1')

    expect(doc.bindings.value).toEqual([])
  })
})

/** 验证各类绑定操作的撤销记录合并与切分粒度。 */
describe('撤销粒度', () => {
  /**
   * 计算文档可连续撤销的总步数。
   * @param doc 待统计的文档实例
   */
  function undoDepth(doc: ReturnType<typeof setup>['doc']): number {
    let depth = 0
    while (doc.canUndo.value) {
      doc.undo()
      depth += 1
    }
    return depth
  }

  /** 验证同槽位连续重写合并为单次撤销记录。 */
  it('同槽连续 write 并成一笔，一次撤销回到写入前', () => {
    const { doc, actions } = setup([binding('anchorValues[0].value')])

    actions.write(binding('anchorValues[0].value', { nodeKey: 'ns=2;s=T' }))
    actions.write(binding('anchorValues[0].value', { nodeKey: 'ns=2;s=T1' }))

    expect(at(doc, 'anchorValues[0].value')?.nodeKey).toBe('ns=2;s=T1')
    doc.undo()
    expect(at(doc, 'anchorValues[0].value')?.nodeKey).toBe(
      'anchorValues[0].value',
    )
    expect(doc.canUndo.value).toBe(false)
  })

  /** 验证同槽位写入后紧接着选点仍合并为单次撤销。 */
  it('写完再挑点位仍是同一段——write 与 applyPickedPoint 共用槽 key', () => {
    const { doc, actions } = setup([binding('anchorValues[0].value')])

    actions.write(binding('anchorValues[0].value', { nodeKey: '手敲一半' }))
    actions.applyPickedPoint('anchorValues[0].value', 'ns=2;s=T1')

    expect(undoDepth(doc)).toBe(1)
  })

  /** 验证不同槽位的连续写入各自独立记入撤销记录。 */
  it('换槽各成一笔，互不合并', () => {
    const { doc, actions } = setup([
      binding('anchorValues[0].value'),
      binding('anchorValues[1].value'),
    ])

    actions.write(binding('anchorValues[0].value', { nodeKey: 'a' }))
    actions.write(binding('anchorValues[1].value', { nodeKey: 'b' }))

    expect(undoDepth(doc)).toBe(2)
  })

  /** 验证绑定、解绑与删行操作各自生成独立的撤销记录。 */
  it('bind / drop / removeRow 各记各的一笔', () => {
    const { doc, actions } = setup([
      binding('anchorValues[0].value'),
      binding('anchorValues[1].value'),
    ])

    actions.bind('anchorValues[2].value')
    actions.drop('anchorValues[0].value')
    actions.removeRow('anchorValues', 0)

    expect(undoDepth(doc)).toBe(3)
  })

  /** 验证增删操作会打断同槽位的连续写入合并段。 */
  it('增删动作打断同槽的连续段，之后再写同槽另起一笔', () => {
    const { doc, actions } = setup([binding('anchorValues[0].value')])

    actions.write(binding('anchorValues[0].value', { nodeKey: 'a' }))
    actions.bind('anchorValues[1].value')
    actions.write(binding('anchorValues[0].value', { nodeKey: 'b' }))

    expect(undoDepth(doc)).toBe(3)
  })
})

/** 验证删除孤立绑定行后的行序重排行为。 */
describe('删孤行', () => {
  /** 验证删除指定行后其后所有行整体前移一格。 */
  it('删掉那一行，其后各行整体前移一格', () => {
    const { doc, actions } = setup([
      binding('anchorValues[0].value'),
      binding('anchorValues[1].value'),
      binding('anchorValues[2].value'),
    ])

    actions.removeRow('anchorValues', 1)

    expect(doc.bindings.value.map((item) => item.nodeKey)).toEqual([
      'anchorValues[0].value',
      'anchorValues[2].value',
    ])
  })
})

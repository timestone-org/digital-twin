/**
 * @fileoverview 2D 孪生文档撤销栈、绑定重排与脏标记契约的单元测试。
 */
import type { BindingPayload } from '@dt/contracts'
import { normalizeTwin2dConfig, statusRowFieldKey } from '@dt/twin2d'
import type { Twin2dConfig } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  TWIN_2D_HISTORY_LIMIT,
  createTwin2dDoc,
} from '@/pages/Twin2dEditor/scripts/twin2dDoc'

/**
 * 构造指定字段键的绑定测试夹具。
 * @param fieldKey 绑定字段键
 */
function binding(fieldKey: string): BindingPayload {
  return {
    id: fieldKey,
    nodeId: 'host',
    fieldKey,
    sourceKind: 'opcua',
    nodeKey: fieldKey,
    staticValueJson: null,
    computeJson: null,
    transformJson: null,
    detailJson: null,
    createdAt: '2026-08-15T00:00:00Z',
    updatedAt: '2026-08-15T00:00:00Z',
  }
}

/**
 * 构造包含指定节点 ID 列表的测试配置。
 * @param ids 节点 ID 列表
 */
function configWith(ids: readonly string[]): Twin2dConfig {
  return normalizeTwin2dConfig({
    nodes: ids.map((id) => ({ id, styleId: 'heat-exchanger' })),
  })
}

const THREE = configWith(['n1', 'n2', 'n3']) // 含三个示例节点的默认配置

/** 构造包含三个节点及其对应绑定的文档实例。 */
function docWithThreeNodes() {
  return createTwin2dDoc({
    config: THREE,
    bindings: [
      binding(statusRowFieldKey(0)),
      binding(statusRowFieldKey(1)),
      binding(statusRowFieldKey(2)),
    ],
  })
}

/**
 * 提取绑定列表中的字段键序列。
 * @param bindings 绑定列表
 */
function keysOf(bindings: readonly BindingPayload[]): string[] {
  return bindings.map((item) => item.fieldKey)
}

/** 验证基础配置写入与引用去重语义。 */
describe('写入', () => {
  /** 验证写入新配置后更新当前配置、撤销状态与脏标记。 */
  it('commit 之后配置换成新的', () => {
    const doc = docWithThreeNodes()

    doc.commit(configWith(['n1']))

    expect(doc.config.value.nodes).toHaveLength(1)
    expect(doc.canUndo.value).toBe(true)
    expect(doc.isDirty.value).toBe(true)
  })

  /** 验证提交同一配置引用时不新增撤销帧也不置脏。 */
  it('引用没变的 commit 直接忽略', () => {
    const doc = docWithThreeNodes()

    doc.commit(doc.config.value)

    expect(doc.canUndo.value).toBe(false)
    expect(doc.isDirty.value).toBe(false)
  })
})

/** 验证节点变更时绑定随实体重排、丢弃与回退的契约。 */
describe('绑定跟着实体走', () => {
  /** 验证删除中间节点后后续绑定行号同步前移。 */
  it('删掉中间那个节点，后面的绑定整体前移', () => {
    const doc = docWithThreeNodes()

    doc.commit(configWith(['n1', 'n3']))

    expect(keysOf(doc.bindings.value)).toEqual([
      statusRowFieldKey(0),
      statusRowFieldKey(1),
    ])
    expect(doc.bindings.value[1]?.id).toBe(statusRowFieldKey(2))
  })

  /** 验证被删节点的绑定随之丢弃。 */
  it('实体没了的那条绑定整条丢弃，不占行号', () => {
    const doc = docWithThreeNodes()

    doc.commit(configWith(['n1', 'n2']))

    expect(doc.bindings.value).toHaveLength(2)
  })

  /** 验证未识别字段键的绑定在重排时原样保留。 */
  it('认不出的 fieldKey 原样留着', () => {
    const doc = createTwin2dDoc({
      config: THREE,
      bindings: [binding('title'), binding(statusRowFieldKey(2))],
    })

    doc.commit(configWith(['n1', 'n2', 'n3']))

    expect(keysOf(doc.bindings.value)).toContain('title')
  })

  /** 验证撤销配置修改时绑定同步恢复到原行号。 */
  it('撤销回去，绑定跟着回到旧行号', () => {
    const doc = docWithThreeNodes()
    doc.commit(configWith(['n1', 'n3']))

    doc.undo()

    expect(keysOf(doc.bindings.value)).toHaveLength(3)
    expect(doc.config.value.nodes).toHaveLength(3)
  })
})

/** 验证合并写入与合并边界切分规则。 */
describe('合并写入', () => {
  /** 验证相同合并键的连续写入只占用一帧撤销记录。 */
  it('同一段连续动作只占一格撤销栈', () => {
    const doc = docWithThreeNodes()

    doc.commitMerged(configWith(['n1', 'n2']), 'drag:n3')
    doc.commitMerged(configWith(['n1']), 'drag:n3')
    doc.undo()

    expect(doc.config.value.nodes).toHaveLength(3)
  })

  /** 验证合并键切换时生成新的撤销帧。 */
  it('换一段动作就另起一帧', () => {
    const doc = docWithThreeNodes()

    doc.commitMerged(configWith(['n1', 'n2']), 'drag:n3')
    doc.commitMerged(configWith(['n1']), 'drag:n2')
    doc.undo()

    expect(doc.config.value.nodes).toHaveLength(2)
  })

  /** 验证结束合并后相同键的写入会开启新帧。 */
  it('endMerge 之后同一个 key 也重新开一帧', () => {
    const doc = docWithThreeNodes()

    doc.commitMerged(configWith(['n1', 'n2']), 'drag:n3')
    doc.endMerge()
    doc.commitMerged(configWith(['n1']), 'drag:n3')
    doc.undo()

    expect(doc.config.value.nodes).toHaveLength(2)
  })

  /** 验证普通写入会截断前后同键的合并序列。 */
  it('中间插一笔普通写入就断段', () => {
    const doc = docWithThreeNodes()

    doc.commitMerged(configWith(['n1', 'n2']), 'drag:n3')
    doc.commit(configWith(['n2', 'n3']))
    doc.commitMerged(configWith(['n1']), 'drag:n3')
    doc.undo()

    expect(doc.config.value.nodes.map((item) => item.id)).toEqual(['n2', 'n3'])
  })

  /** 验证引用未变化的合并写入不会入栈。 */
  it('引用没变的合并写入也直接忽略', () => {
    const doc = docWithThreeNodes()

    doc.commitMerged(doc.config.value, 'drag:n3')

    expect(doc.canUndo.value).toBe(false)
  })
})

/** 验证仅修改绑定时的入栈与合并规则。 */
describe('只改绑定', () => {
  /** 验证单次绑定写入独立成帧且不影响配置。 */
  it('一次性写入自成一帧', () => {
    const doc = docWithThreeNodes()

    doc.commitBindings([binding(statusRowFieldKey(0))])

    expect(doc.bindings.value).toHaveLength(1)
    expect(doc.canUndo.value).toBe(true)
    expect(doc.config.value.nodes).toHaveLength(3)
  })

  /** 验证相同键的连续绑定写入合并为一帧。 */
  it('同 key 的连续写入并成一笔撤销', () => {
    const doc = docWithThreeNodes()

    doc.commitBindings([binding('a')], 'binding:n1:v')
    doc.commitBindings([binding('ab')], 'binding:n1:v')
    doc.undo()

    expect(doc.bindings.value).toHaveLength(3)
  })

  /** 验证不同槽位的绑定写入各自成帧。 */
  it('换一个槽就另起一帧', () => {
    const doc = docWithThreeNodes()

    doc.commitBindings([binding('a')], 'binding:n1:v')
    doc.commitBindings([binding('ab')], 'binding:n2:v')
    doc.undo()

    expect(keysOf(doc.bindings.value)).toEqual(['a'])
  })
})

/** 验证撤销与重做栈的基础行为。 */
describe('撤销与重做', () => {
  /** 验证初始状态下撤销与重做均不可用。 */
  it('一开始既不能撤销也不能重做', () => {
    const doc = docWithThreeNodes()

    expect(doc.canUndo.value).toBe(false)
    expect(doc.canRedo.value).toBe(false)
  })

  /** 验证撤销后可通过重做恢复最新配置。 */
  it('撤销之后能重做回去', () => {
    const doc = docWithThreeNodes()
    doc.commit(configWith(['n1']))

    doc.undo()
    expect(doc.canRedo.value).toBe(true)
    doc.redo()

    expect(doc.config.value.nodes).toHaveLength(1)
  })

  /** 验证边界上的撤销与重做保持为空操作。 */
  it('到头了再撤销 / 再重做都是空操作', () => {
    const doc = docWithThreeNodes()

    doc.undo()
    doc.redo()

    expect(doc.config.value.nodes).toHaveLength(3)
    expect(doc.isDirty.value).toBe(false)
  })

  /** 验证撤销后执行新写入会丢弃重做分支。 */
  it('撤销之后再写，重做入口关掉', () => {
    const doc = docWithThreeNodes()
    doc.commit(configWith(['n1']))
    doc.undo()

    doc.commit(configWith(['n2']))

    expect(doc.canRedo.value).toBe(false)
  })
})

/** 验证脏标记计算、保存基准同步与撤销栈容量上限。 */
describe('脏标记', () => {
  /** 验证保存回执移除失效绑定后撤销与重做均不会恢复已移除绑定。 */
  it('保存回执清除旧点位，撤销和重做不会重新绑定它', () => {
    const removed = binding(statusRowFieldKey(1))
    const retained = binding(statusRowFieldKey(2))
    const doc = createTwin2dDoc({
      config: THREE,
      bindings: [removed, retained],
    })
    doc.commit({ ...THREE, canvas: { ...THREE.canvas, background: '#112233' } })
    const sent = { config: doc.config.value, bindings: doc.bindings.value }

    doc.markSaved(sent, [retained])

    expect(doc.bindings.value).toEqual([retained])
    expect(doc.isDirty.value).toBe(false)
    doc.undo()
    expect(doc.config.value.canvas.background).toBe(THREE.canvas.background)
    expect(doc.bindings.value).toEqual([retained])
    doc.redo()
    expect(doc.bindings.value).toEqual([retained])
    expect(doc.isDirty.value).toBe(false)
  })

  /** 验证替换已保存分支后的新帧仍视为未保存。 */
  it('已保存分支被撤销后替换，同索引的新帧仍是未保存', () => {
    const doc = docWithThreeNodes()
    doc.commit(configWith(['n1']))
    doc.markSaved()
    doc.undo()
    doc.commit(configWith(['n2']))
    expect(doc.isDirty.value).toBe(true)
  })

  /** 验证标记保存后当前帧变为干净状态。 */
  it('存过之后当前这一帧成为干净基准', () => {
    const doc = docWithThreeNodes()
    doc.commit(configWith(['n1']))

    doc.markSaved()

    expect(doc.isDirty.value).toBe(false)
  })

  /** 验证保存后执行撤销会重新进入脏状态。 */
  it('存过之后再撤销回去仍然算脏', () => {
    const doc = docWithThreeNodes()
    doc.commit(configWith(['n1']))
    doc.markSaved()

    doc.undo()

    expect(doc.isDirty.value).toBe(true)
  })

  /** 验证已保存帧超出撤销栈容量被淘汰后文档保持脏状态。 */
  it('已保存那一帧被挤出撤销栈后一律算脏', () => {
    const doc = docWithThreeNodes()

    for (let step = 0; step <= TWIN_2D_HISTORY_LIMIT; step += 1) {
      doc.commit(configWith(['n1', `extra${step}`]))
    }
    for (let step = 0; step < TWIN_2D_HISTORY_LIMIT; step += 1) doc.undo()

    expect(doc.isDirty.value).toBe(true)
  })

  /** 验证撤销栈深度受配置上限约束。 */
  it('撤销栈不会无限长', () => {
    const doc = docWithThreeNodes()

    for (let step = 0; step <= TWIN_2D_HISTORY_LIMIT * 2; step += 1) {
      doc.commit(configWith(['n1', `extra${step}`]))
    }
    let depth = 0
    while (doc.canUndo.value) {
      doc.undo()
      depth += 1
    }

    expect(depth).toBe(TWIN_2D_HISTORY_LIMIT - 1)
  })
})

/** 验证撤销与重做会中断同槽位绑定的合并状态。 */
describe('撤销重做终止绑定合并', () => {
  /** 验证撤销后再次编辑同一槽位会创建新的可撤销帧。 */
  it('撤销后继续编辑同槽仍是未保存新帧且可撤销', () => {
    const doc = docWithThreeNodes()
    const original = doc.bindings.value
    doc.commitBindings(
      [{ ...binding(statusRowFieldKey(0)), nodeKey: 'source:A' }],
      'binding:n1:value',
    )
    doc.undo()
    expect(doc.isDirty.value).toBe(false)
    doc.commitBindings(
      [{ ...binding(statusRowFieldKey(0)), nodeKey: 'source:B' }],
      'binding:n1:value',
    )
    expect(doc.isDirty.value).toBe(true)
    expect(doc.canUndo.value).toBe(true)
    doc.undo()
    expect(doc.bindings.value).toEqual(original)
  })

  /** 验证重做后再次编辑同一槽位独立成帧。 */
  it('重做后同槽再次编辑独立于已重做的旧帧', () => {
    const doc = docWithThreeNodes()
    doc.commitBindings(
      [{ ...binding(statusRowFieldKey(0)), nodeKey: 'source:A' }],
      'binding:n1:value',
    )
    doc.undo()
    doc.redo()
    doc.commitBindings(
      [{ ...binding(statusRowFieldKey(0)), nodeKey: 'source:B' }],
      'binding:n1:value',
    )
    doc.undo()
    expect(doc.bindings.value[0]?.nodeKey).toBe('source:A')
  })
})

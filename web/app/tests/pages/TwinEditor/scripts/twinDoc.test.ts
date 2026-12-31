/** @fileoverview 验证孪生编辑文档的配置写入、绑定重排、撤销重做、脏状态、历史上限与合并帧行为。 */
import type { BindingPayload } from '@dt/contracts'
import {
  missingAnimationNames,
  removeMissingAnimations,
} from '@/pages/TwinEditor/scripts/missingAnimations'
import { normalizeTwinConfig } from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import {
  TWIN_HISTORY_LIMIT,
  createTwinDoc,
} from '@/pages/TwinEditor/scripts/twinDoc'

/**
 * 构造测试用的绑定记录。
 * @param fieldKey 绑定槽位键
 */
function binding(fieldKey: string): BindingPayload {
  return {
    id: fieldKey,
    nodeId: 'n1',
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

// 包含三个锚点的基础测试配置
const CONFIG = normalizeTwinConfig({
  anchors: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }],
})

/** 创建包含三个锚点及其对应绑定的测试文档实例。 */
function docWithThreeAnchors() {
  return createTwinDoc({
    config: CONFIG,
    bindings: [
      binding('anchorValues[0].value'),
      binding('anchorValues[1].value'),
      binding('anchorValues[2].value'),
    ],
  })
}

/** 验证配置提交时的更新、保存读回与同引用忽略行为。 */
describe('写入', () => {
  /** 验证提交新配置后文档当前配置同步更新。 */
  it('commit 之后配置换成新的', () => {
    const doc = docWithThreeAnchors()
    const next = normalizeTwinConfig({ anchors: [{ id: 'a1' }] })

    doc.commit(next)

    expect(doc.config.value.anchors).toHaveLength(1)
  })

  /** 验证信息牌和部件详情的多状态列表在保存读回及撤销重做后保持完整。 */
  it('信息牌和部件详情的多状态列表在保存读回及撤销重做后保留', () => {
    const states = [
      { id: 'on', value: '1', label: '运行', tone: 'success' },
      { id: 'off', value: '0', label: '停止', tone: 'neutral' },
      { id: 'standby', value: '2', label: '待机', tone: 'warning' },
      { id: 'fault', value: '3', label: '故障', tone: 'danger' },
    ]
    const field = {
      key: 'status',
      label: '设备状态',
      kind: 'status',
      state: { states, unknownLabel: '未接入' },
    }
    const initial = normalizeTwinConfig({
      panels: [{ id: 'p1', fields: [{ key: 'status' }] }],
      parts: [{ id: 'part1', detail: { fields: [{ key: 'status' }] } }],
    })
    const bindings = [
      binding('panelValues[0].value'),
      binding('partFieldValues[0].value'),
    ]
    const doc = createTwinDoc({ config: initial, bindings })
    doc.commit(
      normalizeTwinConfig({
        panels: [{ id: 'p1', fields: [field] }],
        parts: [{ id: 'part1', detail: { fields: [field] } }],
      }),
    )
    doc.markSaved()
    const readback = normalizeTwinConfig(
      JSON.parse(JSON.stringify(doc.config.value)),
    )
    expect(readback.panels[0]?.fields[0]?.state?.states).toEqual(states)
    expect(readback.parts[0]?.detail.fields[0]?.state?.states).toEqual(states)
    expect(doc.bindings.value).toEqual(bindings)
    doc.undo()
    expect(doc.isDirty.value).toBe(true)
    doc.redo()
    expect(doc.config.value.panels[0]?.fields[0]?.state?.states).toEqual(states)
    expect(doc.isDirty.value).toBe(false)
  })

  /** 验证提交未发生引用变化的配置不会产生撤销记录或脏标记。 */
  it('引用没变的 commit 直接忽略', () => {
    const doc = docWithThreeAnchors()

    doc.commit(doc.config.value)

    expect(doc.canUndo.value).toBe(false)
    expect(doc.isDirty.value).toBe(false)
  })
})

/** 验证实体增删及撤销时绑定的同步重排与恢复行为。 */
describe('绑定跟着实体走', () => {
  /** 验证删除中间锚点后其后的绑定整体前移且保留原来源。 */
  it('删掉中间那个锚点，后面的绑定整体前移', () => {
    const doc = docWithThreeAnchors()

    doc.commit(normalizeTwinConfig({ anchors: [{ id: 'a1' }, { id: 'a3' }] }))

    expect(doc.bindings.value.map((item) => item.fieldKey)).toEqual([
      'anchorValues[0].value',
      'anchorValues[1].value',
    ])
    expect(doc.bindings.value[1]?.nodeKey).toBe('anchorValues[2].value')
  })

  /** 验证删除锚点实体时移除其对应的绑定记录。 */
  it('被删实体自己那条绑定整条丢掉', () => {
    const doc = docWithThreeAnchors()

    doc.commit(normalizeTwinConfig({ anchors: [{ id: 'a2' }, { id: 'a3' }] }))

    expect(doc.bindings.value).toHaveLength(2)
  })

  /** 验证撤销配置删除后对应绑定一并恢复。 */
  it('撤销之后绑定也跟着回到上一帧', () => {
    const doc = docWithThreeAnchors()
    doc.commit(normalizeTwinConfig({ anchors: [{ id: 'a1' }] }))

    doc.undo()

    expect(doc.bindings.value).toHaveLength(3)
  })
})

/** 验证文档的撤销、重做、边界无操作与分支截断行为。 */
describe('撤销与重做', () => {
  /** 验证撤销可回退至上一状态且重做可恢复。 */
  it('撤销回到上一帧，重做再回来', () => {
    const doc = docWithThreeAnchors()
    doc.commit(normalizeTwinConfig({ anchors: [{ id: 'a1' }] }))

    doc.undo()
    expect(doc.config.value.anchors).toHaveLength(3)

    doc.redo()
    expect(doc.config.value.anchors).toHaveLength(1)
  })

  /** 验证在历史首尾边界执行撤销或重做不会改变状态。 */
  it('第一帧上撤销无效，末帧上重做无效', () => {
    const doc = docWithThreeAnchors()

    doc.undo()
    doc.redo()

    expect(doc.config.value.anchors).toHaveLength(3)
    expect(doc.canUndo.value).toBe(false)
    expect(doc.canRedo.value).toBe(false)
  })

  /** 验证撤销后继续提交新改动会截断重做历史。 */
  it('撤销之后再写一次，重做链断掉', () => {
    const doc = docWithThreeAnchors()
    doc.commit(normalizeTwinConfig({ anchors: [{ id: 'a1' }] }))
    doc.undo()

    doc.commit(normalizeTwinConfig({ anchors: [{ id: 'a2' }] }))

    expect(doc.canRedo.value).toBe(false)
    expect(doc.config.value.anchors[0]?.id).toBe('a2')
  })
})

/** 验证文档在保存、并发换绑、分支切换及撤销重做时的脏状态判定。 */
describe('脏标记', () => {
  /** 验证保存回执会清除旧绑定并保留在途期间重新绑定的新点位。 */
  it('保存回执清除旧点位，但保留在途期间换绑到的新点位', () => {
    const removed = binding('anchorValues[0].value')
    const retained = binding('anchorValues[1].value')
    const doc = createTwinDoc({ config: CONFIG, bindings: [removed, retained] })
    doc.commit({
      ...CONFIG,
      viewpoints: { ...CONFIG.viewpoints, enabled: true },
    })
    const sent = { config: doc.config.value, bindings: doc.bindings.value }
    const rebound = { ...removed, nodeKey: 'fixture:new_point' }
    doc.commitBindings([rebound, retained])

    doc.markSaved(sent, [retained])

    expect(doc.bindings.value).toEqual([rebound, retained])
    expect(doc.isDirty.value).toBe(true)
    doc.undo()
    expect(doc.bindings.value).toEqual([retained])
    expect(doc.isDirty.value).toBe(false)
    doc.undo()
    expect(doc.bindings.value).toEqual([retained])
    doc.redo()
    doc.redo()
    expect(doc.bindings.value).toEqual([rebound, retained])
  })

  /** 验证已保存的未来状态被新编辑分支替换后文档保持未保存状态。 */
  it('已保存的未来帧被新分支替换后仍为未保存', () => {
    const doc = docWithThreeAnchors()
    doc.commit(normalizeTwinConfig({ anchors: [{ id: 'saved' }] }))
    doc.markSaved()
    doc.undo()
    doc.commit(normalizeTwinConfig({ anchors: [{ id: 'branch' }] }))

    expect(doc.isDirty.value).toBe(true)
    expect(doc.canRedo.value).toBe(false)
    doc.undo()
    expect(doc.isDirty.value).toBe(true)
  })

  /** 验证保存操作结束配置合并段，使后续同键修改可独立撤销回已保存状态。 */
  it('保存结束配置合并段，后续同 key 修改可独立撤销回已保存帧', () => {
    const doc = docWithThreeAnchors()
    doc.commitMerged(
      normalizeTwinConfig({ anchors: [{ id: 'saved' }] }),
      'gizmo',
    )
    doc.markSaved()
    doc.commitMerged(
      normalizeTwinConfig({ anchors: [{ id: 'next' }] }),
      'gizmo',
    )

    expect(doc.isDirty.value).toBe(true)
    doc.undo()
    expect(doc.config.value.anchors[0]?.id).toBe('saved')
    expect(doc.isDirty.value).toBe(false)
  })

  /** 验证保存操作结束绑定合并段，使后续绑定修改可独立撤销回已保存状态。 */
  it('保存结束绑定合并段，后续绑定可撤销回已保存帧', () => {
    const doc = docWithThreeAnchors()
    doc.commitBindings([binding('anchorValues[0].value')], 'binding:n1:slot')
    doc.markSaved()
    doc.commitBindings([], 'binding:n1:slot')

    expect(doc.isDirty.value).toBe(true)
    doc.undo()
    expect(doc.bindings.value).toHaveLength(1)
    expect(doc.isDirty.value).toBe(false)
  })

  /** 验证修改后标记为脏且撤销回已保存状态后恢复干净。 */
  it('写一次就脏，撤销回已保存那一帧就不脏', () => {
    const doc = docWithThreeAnchors()
    doc.commit(normalizeTwinConfig({ anchors: [{ id: 'a1' }] }))
    expect(doc.isDirty.value).toBe(true)

    doc.undo()

    expect(doc.isDirty.value).toBe(false)
  })

  /** 验证标记已保存后当前状态成为新的干净基准。 */
  it('markSaved 之后当前帧成为新的干净基准', () => {
    const doc = docWithThreeAnchors()
    doc.commit(normalizeTwinConfig({ anchors: [{ id: 'a1' }] }))

    doc.markSaved()

    expect(doc.isDirty.value).toBe(false)
    doc.undo()
    expect(doc.isDirty.value).toBe(true)
  })
})

/** 验证历史记录数量达到上限时的裁剪与脏状态兜底行为。 */
describe('撤销栈封顶', () => {
  /** 验证历史记录超过上限时移除最早记录以限制深度。 */
  it('超过上限时从头砍，栈不再增长', () => {
    const doc = docWithThreeAnchors()
    for (let index = 0; index < TWIN_HISTORY_LIMIT + 20; index += 1) {
      doc.commit(normalizeTwinConfig({ anchors: [{ id: `a${index}` }] }))
    }

    let depth = 0
    while (doc.canUndo.value) {
      doc.undo()
      depth += 1
    }

    expect(depth).toBe(TWIN_HISTORY_LIMIT - 1)
  })

  /** 验证已保存基准状态被挤出历史后文档始终视为脏。 */
  it('已保存的那一帧被挤出栈之后一律算脏', () => {
    const doc = docWithThreeAnchors()
    doc.markSaved()
    for (let index = 0; index < TWIN_HISTORY_LIMIT + 5; index += 1) {
      doc.commit(normalizeTwinConfig({ anchors: [{ id: `a${index}` }] }))
    }

    while (doc.canUndo.value) doc.undo()

    expect(doc.isDirty.value).toBe(true)
  })
})

/** 验证仅更新绑定列表时的独立性与可撤销性。 */
describe('只改绑定', () => {
  /** 验证单独提交绑定会替换绑定、保持配置不变且支持撤销。 */
  it('commitBindings 换掉绑定、不动配置，并且可撤销', () => {
    const doc = docWithThreeAnchors()

    doc.commitBindings([binding('anchorValues[0].value')])

    expect(doc.bindings.value).toHaveLength(1)
    expect(doc.config.value.anchors).toHaveLength(3)

    doc.undo()
    expect(doc.bindings.value).toHaveLength(3)
  })
})

/** 验证连续动作合并及撤销重做对合并段的打断行为。 */
describe('连续动作的并帧', () => {
  /** 验证撤销会打断配置合并段，避免后续同键写入吞并初始状态。 */
  it('撤销打断合并段，再写同 key 不会吞掉初始帧', () => {
    const doc = docWithThreeAnchors()
    doc.commitMerged(
      normalizeTwinConfig({ anchors: [{ id: 'first' }] }),
      'gizmo',
    )
    doc.undo()
    doc.commitMerged(
      normalizeTwinConfig({ anchors: [{ id: 'branch' }] }),
      'gizmo',
    )

    expect(doc.isDirty.value).toBe(true)
    expect(doc.canUndo.value).toBe(true)
    doc.undo()
    expect(doc.config.value).toBe(CONFIG)
    expect(doc.bindings.value).toHaveLength(3)
  })

  /** 验证重做会打断配置合并段，使后续同键写入可撤销回重做状态。 */
  it('重做打断合并段，后续同 key 写入可撤销回重做帧', () => {
    const doc = docWithThreeAnchors()
    doc.commitMerged(
      normalizeTwinConfig({ anchors: [{ id: 'first' }] }),
      'gizmo',
    )
    doc.undo()
    doc.redo()
    doc.commitMerged(
      normalizeTwinConfig({ anchors: [{ id: 'next' }] }),
      'gizmo',
    )

    doc.undo()
    expect(doc.config.value.anchors[0]?.id).toBe('first')
    doc.undo()
    expect(doc.config.value).toBe(CONFIG)
  })

  /** 验证撤销会打断绑定合并段并保留可撤销起点。 */
  it('撤销打断绑定合并段，新绑定保留可撤销的起点', () => {
    const doc = docWithThreeAnchors()
    doc.commitBindings([], 'binding:n1:slot')
    doc.undo()
    doc.commitBindings([binding('anchorValues[0].value')], 'binding:n1:slot')

    expect(doc.isDirty.value).toBe(true)
    expect(doc.canUndo.value).toBe(true)
    doc.undo()
    expect(doc.bindings.value).toHaveLength(3)
  })

  /** 验证相同合并键的连续配置提交合并为单步撤销记录。 */
  it('同 key 的 commitMerged 替换当前帧，一次撤销回到拖动前', () => {
    const doc = docWithThreeAnchors()

    doc.commitMerged(normalizeTwinConfig({ anchors: [{ id: 'g1' }] }), 'gizmo')
    doc.commitMerged(normalizeTwinConfig({ anchors: [{ id: 'g2' }] }), 'gizmo')

    expect(doc.config.value.anchors[0]?.id).toBe('g2')
    doc.undo()
    expect(doc.config.value.anchors).toHaveLength(3)
    expect(doc.canUndo.value).toBe(false)
  })
})

/** 验证绑定写入的合并规则及各类操作对合并段的打断行为。 */
describe('绑定写入的并帧', () => {
  const ONE = [binding('anchorValues[0].value')]
  const TWO = [
    binding('anchorValues[0].value'),
    binding('anchorValues[1].value'),
  ]

  /**
   * 计算文档可连续撤销的总步数。
   * @param doc 待统计的文档实例
   */
  function undoDepth(doc: ReturnType<typeof docWithThreeAnchors>): number {
    let depth = 0
    while (doc.canUndo.value) {
      doc.undo()
      depth += 1
    }
    return depth
  }

  /** 验证相同合并键的连续绑定写入合并为单步撤销。 */
  it('同 key 的连续写入替换当前帧，一次撤销整段回退', () => {
    const doc = docWithThreeAnchors()

    doc.commitBindings(ONE, 'binding:n1:slot')
    doc.commitBindings(TWO, 'binding:n1:slot')

    expect(doc.bindings.value).toHaveLength(2)
    doc.undo()
    expect(doc.bindings.value).toHaveLength(3)
    expect(doc.canUndo.value).toBe(false)
  })

  /** 验证不同合并键的绑定写入各自独立记录。 */
  it('换 key 断段另起一帧，各成一笔撤销', () => {
    const doc = docWithThreeAnchors()

    doc.commitBindings(ONE, 'binding:n1:a')
    doc.commitBindings(TWO, 'binding:n1:b')

    expect(undoDepth(doc)).toBe(2)
  })

  /** 验证未指定合并键的绑定写入各自独立成帧。 */
  it('不带 key 的写入永远各成一帧', () => {
    const doc = docWithThreeAnchors()

    doc.commitBindings(ONE)
    doc.commitBindings(TWO)

    expect(undoDepth(doc)).toBe(2)
  })

  /** 验证无合并键写入会打断前后相同合并键的绑定段。 */
  it('同 key 段被一笔不带 key 的写入打断后，再写同 key 是新的一帧', () => {
    const doc = docWithThreeAnchors()

    doc.commitBindings(ONE, 'binding:n1:slot')
    doc.commitBindings(TWO)
    doc.commitBindings(ONE, 'binding:n1:slot')

    expect(undoDepth(doc)).toBe(3)
  })

  /** 验证普通配置提交会打断前后相同合并键的绑定段。 */
  it('普通 commit 打断绑定并帧段', () => {
    const doc = docWithThreeAnchors()

    doc.commitBindings(ONE, 'binding:n1:slot')
    doc.commit(normalizeTwinConfig({ anchors: [{ id: 'a1' }] }))
    doc.commitBindings(TWO, 'binding:n1:slot')

    expect(undoDepth(doc)).toBe(3)
  })

  /** 验证显式结束合并段后再次写入同键会开启新记录。 */
  it('endMerge 结束一段，再写同 key 另起一帧', () => {
    const doc = docWithThreeAnchors()

    doc.commitBindings(ONE, 'binding:n1:slot')
    doc.endMerge()
    doc.commitBindings(TWO, 'binding:n1:slot')

    expect(undoDepth(doc)).toBe(2)
  })

  /** 验证连续配置合并期间插入绑定写入会将前后合并段切分为独立记录。 */
  it('gizmo 拖动中插一笔绑定写入，随后的拖动帧不并进原段', () => {
    const doc = docWithThreeAnchors()

    doc.commitMerged(normalizeTwinConfig({ anchors: [{ id: 'g1' }] }), 'gizmo')
    doc.commitBindings(ONE, 'binding:n1:slot')
    doc.commitMerged(normalizeTwinConfig({ anchors: [{ id: 'g2' }] }), 'gizmo')

    expect(undoDepth(doc)).toBe(3)
  })

  /** 验证合并写入仅替换当前帧而不丢失更早的历史记录。 */
  it('并帧只替换当前帧，不吃掉更早的历史', () => {
    const doc = docWithThreeAnchors()
    doc.commit(normalizeTwinConfig({ anchors: [{ id: 'x' }] }))

    doc.commitBindings(ONE, 'binding:n1:slot')
    doc.commitBindings(TWO, 'binding:n1:slot')

    doc.undo()
    expect(doc.config.value.anchors[0]?.id).toBe('x')
    doc.undo()
    expect(doc.config.value.anchors).toHaveLength(3)
  })
})

/** 验证保存前清理缺失动画会同步删除并重排绑定且支持撤销。 */
it('保存前清理缺失动画，同时删除并重排绑定，支持撤销', () => {
  const config = normalizeTwinConfig({
    model: {
      animations: {
        controls: [
          { clip: 'gone', mode: 'point' },
          { clip: 'keep', mode: 'point' },
        ],
      },
    },
  })
  const doc = createTwinDoc({
    config,
    bindings: [
      binding('animationValues[0].value'),
      binding('animationValues[1].value'),
    ],
  })
  for (const status of ['loading', 'error', 'empty']) {
    const missing = missingAnimationNames(config.model.animations, [], status)
    expect(removeMissingAnimations(config, missing)).toBe(config)
  }
  const missing = missingAnimationNames(
    config.model.animations,
    [{ name: 'keep' }],
    'ready',
  )
  expect(doc.config.value.model.animations.controls).toHaveLength(2)
  doc.commit(removeMissingAnimations(config, missing))
  expect(
    doc.config.value.model.animations.controls.map((control) => control.clip),
  ).toEqual(['keep'])
  expect(doc.bindings.value.map((item) => [item.id, item.fieldKey])).toEqual([
    ['animationValues[1].value', 'animationValues[0].value'],
  ])
  doc.undo()
  expect(doc.config.value.model.animations.controls).toHaveLength(2)
  expect(doc.bindings.value).toHaveLength(2)
  expect(missingAnimationNames(config.model.animations, [], 'ready').size).toBe(
    2,
  )
})

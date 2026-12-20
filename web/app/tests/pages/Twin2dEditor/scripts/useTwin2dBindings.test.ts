/**
 * @fileoverview 2D 孪生编辑器绑定动作、挑点弹窗与撤销合并语义的单元测试。
 */
import type { BindingPayload, CollectPoint } from '@dt/contracts'
import { nodeRowFieldKey, normalizeTwin2dConfig } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'

import { createTwin2dDoc } from '@/pages/Twin2dEditor/scripts/twin2dDoc'
import type { Twin2dDoc } from '@/pages/Twin2dEditor/scripts/twin2dDoc'
import { useTwin2dBindings } from '@/pages/Twin2dEditor/scripts/useTwin2dBindings'
import type { Twin2dBindings } from '@/pages/Twin2dEditor/scripts/useTwin2dBindings'

vi.mock('@/composables/useRealtimeChannel', () => ({
  /** 返回不建立真实连接的实时通道桩对象。 */
  useRealtimeChannel: () => ({ subscribe: () => () => undefined }),
}))

// 含双槽位水箱节点的测试配置
const CONFIG = normalizeTwin2dConfig({
  nodes: [{ id: 'n1', styleId: 'water-tank', x: 10, y: 10 }],
})

const FIRST = nodeRowFieldKey(0) // 第一个节点值槽位的字段键
const SECOND = nodeRowFieldKey(1) // 第二个节点值槽位的字段键

// 测试用采集点位夹具
const POINT: CollectPoint = {
  id: 'pt-1',
  source_id: 'src-1',
  node_key: 'ns=2;s=T1',
  code: 'T1',
  name: '1 号温度',
  address: 'ns=2;s=T1',
  data_type: 'float',
  unit: '℃',
  sampling_interval_ms: 1000,
  deadband: 0,
  archive_enabled: true,
  archive_max_interval_ms: 60_000,
  archive_retention_days: null,
  created_at: '',
  updated_at: '',
}

/**
 * 构造指定初始绑定列表的测试文档实例。
 * @param bindings 初始绑定列表
 */
function docOf(bindings: readonly BindingPayload[] = []): Twin2dDoc {
  return createTwin2dDoc({ config: CONFIG, bindings })
}

/**
 * 在宿主组件内挂载并返回绑定控制器实例。
 * @param doc 目标 2D 孪生文档实例或空值
 */
function bindingsOf(doc: Twin2dDoc | null): Twin2dBindings {
  const box: Twin2dBindings[] = []
  mount(
    defineComponent({
      /** 初始化绑定控制器并渲染占位节点。 */
      setup() {
        box.push(
          useTwin2dBindings(
            () => doc,
            () => '',
            () => 'host',
          ),
        )
        return () => h('div')
      },
    }),
  )
  const found = box[0]
  if (found === undefined) throw new Error('绑定这一支没装起来')
  return found
}

/**
 * 构造指定字段键的归档序列绑定夹具。
 * @param fieldKey 绑定字段键
 */
function archiveBinding(fieldKey: string): BindingPayload {
  return {
    id: fieldKey,
    nodeId: 'host',
    fieldKey,
    sourceKind: 'archive',
    nodeKey: null,
    staticValueJson: null,
    computeJson: null,
    transformJson: null,
    detailJson: null,
    createdAt: '2026-08-20T00:00:00Z',
    updatedAt: '2026-08-20T00:00:00Z',
  }
}

/** 验证绑定增删改与行删除重排在文档态中的行为。 */
describe('接到文档态上', () => {
  /** 验证绑定槽位后绑定列表包含该槽位。 */
  it('绑一个槽之后绑定表里就有它', () => {
    const api = bindingsOf(docOf())

    api.bind(FIRST)

    expect(api.bindings.value.map((item) => item.fieldKey)).toEqual([FIRST])
  })

  /** 验证解绑槽位后绑定列表移除对应项。 */
  it('解绑之后就没了', () => {
    const api = bindingsOf(docOf())
    api.bind(FIRST)

    api.drop(FIRST)

    expect(api.bindings.value).toEqual([])
  })

  /** 验证覆写已存在槽位时沿用原有绑定 ID。 */
  it('写同一个槽时沿用原来那一条的 id', () => {
    const doc = docOf()
    const api = bindingsOf(doc)
    api.bind(FIRST)
    const before = api.bindings.value[0]

    api.write({ ...archiveBinding(FIRST), id: 'brand-new' })

    expect(api.bindings.value[0]?.id).toBe(before?.id)
    expect(api.bindings.value[0]?.sourceKind).toBe('archive')
  })

  /** 验证写入未绑定槽位时会追加新绑定。 */
  it('写一个还没绑过的槽是追加', () => {
    const api = bindingsOf(docOf())

    api.write(archiveBinding(SECOND))

    expect(api.bindings.value.map((item) => item.fieldKey)).toEqual([SECOND])
  })

  /** 验证删除行后后续行的绑定索引连续前移。 */
  it('删掉一行让它后面的整体前移一格', () => {
    const api = bindingsOf(
      docOf([archiveBinding(FIRST), archiveBinding(SECOND)]),
    )

    api.removeRow('nodeValues', 0)

    expect(api.bindings.value.map((item) => item.fieldKey)).toEqual([FIRST])
  })
})

/** 验证挑点弹窗开关与点位回写目标的联动逻辑。 */
describe('挑点弹窗', () => {
  /** 验证选点后写入点位键并关闭挑点弹窗。 */
  it('挑完把点位身份写进那一条绑定，并把弹窗关上', () => {
    const api = bindingsOf(docOf())
    api.bind(FIRST)
    api.pickingFieldKey.value = FIRST

    api.pickPoint(POINT)

    expect(api.bindings.value[0]?.nodeKey).toBe('ns=2;s=T1')
    expect(api.pickingFieldKey.value).toBeNull()
  })

  /** 验证历史序列绑定选点时将点位键写入取数说明。 */
  it('历史序列的绑定把点位身份写进取数说明', () => {
    const api = bindingsOf(docOf([archiveBinding(FIRST)]))
    api.pickingFieldKey.value = FIRST

    api.pickPoint(POINT)

    expect(api.bindings.value[0]?.detailJson).toEqual({
      nodeKey: 'ns=2;s=T1',
      range: { lastWindow: '1h' },
    })
  })

  /** 验证历史序列选点时保留已有取数范围配置。 */
  it('历史序列已经选好的取数范围留着不动', () => {
    const api = bindingsOf(
      docOf([
        {
          ...archiveBinding(FIRST),
          detailJson: { nodeKey: 'old', range: { lastWindow: '7d' } },
        },
      ]),
    )
    api.pickingFieldKey.value = FIRST

    api.pickPoint(POINT)

    expect(api.bindings.value[0]?.detailJson?.range).toEqual({
      lastWindow: '7d',
    })
  })

  /** 验证弹窗关闭状态下调用选点不会修改绑定。 */
  it('弹窗没开时挑到的点位不写给任何人', () => {
    const api = bindingsOf(docOf())
    api.bind(FIRST)

    api.pickPoint(POINT)

    expect(api.bindings.value[0]?.nodeKey).toBeNull()
  })

  /** 验证目标槽位已无绑定时选点仅关闭弹窗而不新建绑定。 */
  it('那个槽已经没有绑定时什么都不写', () => {
    const api = bindingsOf(docOf())
    api.pickingFieldKey.value = FIRST

    api.pickPoint(POINT)

    expect(api.bindings.value).toEqual([])
    expect(api.pickingFieldKey.value).toBeNull()
  })

  /** 验证关闭弹窗仅清空挑点目标而不改动绑定。 */
  it('关掉弹窗只清开关，不动绑定', () => {
    const api = bindingsOf(docOf())
    api.bind(FIRST)
    api.pickingFieldKey.value = FIRST

    api.closePicker(false)

    expect(api.pickingFieldKey.value).toBeNull()
    expect(api.bindings.value).toHaveLength(1)
  })

  /** 验证弹窗报告为开启状态时保留当前挑点目标。 */
  it('弹窗回报开着时不动挑点状态', () => {
    const api = bindingsOf(docOf())
    api.pickingFieldKey.value = FIRST

    api.closePicker(true)

    expect(api.pickingFieldKey.value).toBe(FIRST)
  })
})

/** 验证绑定操作写入撤销栈的合帧与分帧规则。 */
describe('落进撤销栈', () => {
  /** 验证同一槽位的连续写入合并为一帧撤销记录。 */
  it('同一个槽的连续写入并成一笔', () => {
    const doc = docOf()
    const api = bindingsOf(doc)
    api.bind(FIRST)
    api.write({ ...archiveBinding(FIRST), nodeKey: 'a' })
    api.write({ ...archiveBinding(FIRST), nodeKey: 'b' })

    doc.undo()

    expect(api.bindings.value[0]?.nodeKey).toBeNull()
    expect(doc.canUndo.value).toBe(true)
  })

  /** 验证新建绑定单独占用一帧撤销记录。 */
  it('建一条绑定自己占一笔', () => {
    const doc = docOf()
    const api = bindingsOf(doc)
    api.bind(FIRST)

    doc.undo()

    expect(api.bindings.value).toEqual([])
  })

  /** 验证切换写入槽位时开启新的撤销帧。 */
  it('换一个槽写就另起一笔', () => {
    const doc = docOf()
    const api = bindingsOf(doc)
    api.write({ ...archiveBinding(FIRST), nodeKey: 'a' })
    api.write({ ...archiveBinding(SECOND), nodeKey: 'b' })

    doc.undo()

    expect(api.bindings.value.map((item) => item.fieldKey)).toEqual([FIRST])
  })
})

/** 验证批量写入绑定的合帧与 ID 复用契约。 */
describe('一批写入', () => {
  /** 验证批量写入仅占用一帧撤销记录并保留已有绑定 ID。 */
  it('整批只占一笔撤销，同 fieldKey 的沿用旧 id', () => {
    const doc = docOf()
    const api = bindingsOf(doc)
    api.bind(FIRST)
    const firstId = api.bindings.value[0]?.id

    api.writeMany([
      { ...archiveBinding(FIRST), nodeKey: 'a' },
      { ...archiveBinding(SECOND), nodeKey: 'b' },
    ])

    expect(api.bindings.value.map((item) => item.nodeKey)).toEqual(['a', 'b'])
    expect(api.bindings.value[0]?.id).toBe(firstId)
    doc.undo()
    expect(api.bindings.value.map((item) => item.fieldKey)).toEqual([FIRST])
  })

  /** 验证空批量写入不会生成撤销帧。 */
  it('空的一批不落帧', () => {
    const doc = docOf()
    const api = bindingsOf(doc)

    api.writeMany([])

    expect(doc.canUndo.value).toBe(false)
  })
})

/** 验证文档尚未加载时全部绑定动作均安全无操作。 */
describe('文档还没读出来', () => {
  /** 验证空文档下增删改绑定动作均不抛异常且列表为空。 */
  it('绑定表是空的，四个动作全是空操作而不是抛异常', () => {
    const api = bindingsOf(null)

    api.bind(FIRST)
    api.drop(FIRST)
    api.removeRow('nodeValues', 0)
    api.write(archiveBinding(FIRST))

    expect(api.bindings.value).toEqual([])
  })

  /** 验证空文档下选点仅关闭弹窗且不产生绑定。 */
  it('挑点也只是把弹窗关上', () => {
    const api = bindingsOf(null)
    api.pickingFieldKey.value = FIRST

    api.pickPoint(POINT)

    expect(api.bindings.value).toEqual([])
    expect(api.pickingFieldKey.value).toBeNull()
  })
})

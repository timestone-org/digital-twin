/**
 * @fileoverview 验证绑定行文档序推导、运行时数据缝合、行数统计与行名表之间的一致性契约。
 */
import { describe, expect, it } from 'vitest'

import {
  twin2dBindingRows,
  twin2dRowCounts,
  twin2dRowLabels,
} from '../src/bindingRows'
import { twin2dValues } from '../src/bindingValues'
import {
  TWIN_2D_EDGE_BINDING_KEY,
  TWIN_2D_NODE_BINDING_KEY,
  TWIN_2D_STATUS_BINDING_KEY,
} from '../src/constants'
import { normalizeTwin2dConfig } from '../src/normalize'

/** 绑定行归属的槽位键、实体标识与子槽位描述。 */
interface RowSeat {
  slotKey: string
  entityId: string
  entitySlot: string
}

// 包含多种节点样式、不等槽位数与派生槽的测试配置
const CONFIG = normalizeTwin2dConfig({
  styles: [
    {
      id: 'pump',
      slots: [
        { key: 'rpm', label: '转速' },
        { key: 'kw', label: '功率' },
        {
          key: 'eff',
          label: '能效',
          kind: 'derived',
          expr: {
            kind: 'ratio',
            num: { kind: 'slot', slot: 'kw' },
            den: { kind: 'slot', slot: 'rpm' },
            scale: 100,
          },
        },
        { key: 'idle', label: '无人引用' },
      ],
      prims: [{ id: 't-rpm', kind: 'txt', src: { kind: 'slot', slot: 'rpm' } }],
    },
    {
      id: 'tank',
      slots: [
        { key: 'level', label: '液位' },
        { key: 'temp', label: '温度' },
        { key: 'alarm', label: '报警' },
      ],
      prims: [
        { id: 't-level', kind: 'txt', src: { kind: 'slot', slot: 'level' } },
      ],
      variants: [
        {
          id: 'hot',
          when: { kind: 'slot', slot: 'temp', op: 'gt', value: 80 },
          patch: { 't-level': { src: { kind: 'slot', slot: 'alarm' } } },
        },
      ],
    },
    {
      id: 'meter',
      slots: [{ key: 'kwh', label: '电能' }],
      prims: [
        {
          id: 'v-on',
          kind: 'vec',
          when: { kind: 'slot', slot: 'kwh', op: 'gt', value: 0 },
        },
      ],
    },
  ],
  nodes: [
    {
      id: 'n1',
      styleId: 'pump',
      label: '一号泵',
      slots: [{ key: 'vib', label: '振动' }],
      layers: [
        { id: 'l-vib', kind: 'txt', src: { kind: 'slot', slot: 'vib' } },
      ],
    },
    {
      id: 'n2',
      styleId: 'tank',
      label: '缓冲罐',
      slots: [{ key: 'press', label: '压力' }],
      patch: {
        't-level': {
          when: { kind: 'slot', slot: 'press', op: 'gte', value: 1 },
        },
      },
    },
    { id: 'n3', styleId: 'meter', label: '总表' },
    { id: 'n4', styleId: 'pump', label: '二号泵' },
  ],
  edges: [
    { id: 'e1', from: { nodeId: 'n1' }, to: { nodeId: 'n2' } },
    { id: 'e2', from: { nodeId: 'n2' }, to: { nodeId: 'n3' } },
    { id: 'e3', from: { nodeId: 'n1' }, to: { nodeId: 'n4' } },
  ],
})

/**
 * 构造节点读数绑定行的归属描述。
 * @param entityId 节点标识
 * @param entitySlot 节点槽位键
 */
function nodeSeat(entityId: string, entitySlot: string): RowSeat {
  return { slotKey: TWIN_2D_NODE_BINDING_KEY, entityId, entitySlot }
}

// 预期的绑定行归属顺序表
const EXPECTED: readonly RowSeat[] = [
  nodeSeat('n1', 'rpm'),
  nodeSeat('n1', 'kw'),
  nodeSeat('n1', 'vib'),
  nodeSeat('n2', 'level'),
  nodeSeat('n2', 'temp'),
  nodeSeat('n2', 'alarm'),
  nodeSeat('n2', 'press'),
  nodeSeat('n3', 'kwh'),
  nodeSeat('n4', 'rpm'),
  nodeSeat('n4', 'kw'),
  { slotKey: TWIN_2D_STATUS_BINDING_KEY, entityId: 'n1', entitySlot: '' },
  { slotKey: TWIN_2D_STATUS_BINDING_KEY, entityId: 'n2', entitySlot: '' },
  { slotKey: TWIN_2D_STATUS_BINDING_KEY, entityId: 'n3', entitySlot: '' },
  { slotKey: TWIN_2D_STATUS_BINDING_KEY, entityId: 'n4', entitySlot: '' },
  { slotKey: TWIN_2D_EDGE_BINDING_KEY, entityId: 'e1', entitySlot: '' },
  { slotKey: TWIN_2D_EDGE_BINDING_KEY, entityId: 'e2', entitySlot: '' },
  { slotKey: TWIN_2D_EDGE_BINDING_KEY, entityId: 'e3', entitySlot: '' },
]

/**
 * 筛选预期表中属于指定绑定槽位的行归属。
 * @param slotKey 绑定槽位键
 */
function expectedOf(slotKey: string): RowSeat[] {
  return EXPECTED.filter((seat) => seat.slotKey === slotKey)
}

// 按预期行序生成的带行号标记输入数据包
const BAG: Record<string, unknown> = {
  [TWIN_2D_NODE_BINDING_KEY]: expectedOf(TWIN_2D_NODE_BINDING_KEY).map(
    (_seat, index) => ({ value: `v${index}` }),
  ),
  [TWIN_2D_STATUS_BINDING_KEY]: expectedOf(TWIN_2D_STATUS_BINDING_KEY).map(
    (_seat, index) => ({ status: `s${index}` }),
  ),
  [TWIN_2D_EDGE_BINDING_KEY]: expectedOf(TWIN_2D_EDGE_BINDING_KEY).map(
    (_seat, index) => ({
      active: `a${index}`,
      direction: `d${index}`,
      value: `w${index}`,
    }),
  ),
}

const LIVE = twin2dValues(CONFIG, BAG) // 运行时缝合后的实时数据结果

/**
 * 解析带前缀标记字符串中的整数行号。
 * @param value 待解析的字段值
 * @param prefix 期望的标记前缀
 */
function markIndex(value: unknown, prefix: string): number | null {
  if (typeof value !== 'string' || !value.startsWith(prefix)) return null
  const index = Number(value.slice(prefix.length))
  return Number.isInteger(index) ? index : null
}

/**
 * 按行号排序归属记录并校验不存在重复行号。
 * @param pairs 行号与行归属记录的配对数组
 */
function seatsByIndex(
  pairs: readonly (readonly [number, RowSeat])[],
): RowSeat[] {
  const byIndex = new Map<number, RowSeat>()
  for (const [index, seat] of pairs) {
    expect(byIndex.has(index)).toBe(false)
    byIndex.set(index, seat)
  }
  return [...byIndex.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([, seat]) => seat)
}

/** 收集节点读数缝合结果对应的实际行顺序。 */
function consumedNodeSeats(): RowSeat[] {
  const pairs: [number, RowSeat][] = []
  for (const [entityId, slots] of Object.entries(LIVE.slots)) {
    for (const [entitySlot, value] of slots) {
      const index = markIndex(value, 'v')
      if (index !== null) pairs.push([index, nodeSeat(entityId, entitySlot)])
    }
  }
  return seatsByIndex(pairs)
}

/** 收集节点状态缝合结果对应的实际行顺序。 */
function consumedStatusSeats(): RowSeat[] {
  const pairs: [number, RowSeat][] = []
  for (const [entityId, value] of Object.entries(LIVE.status)) {
    const index = markIndex(value, 's')
    if (index === null) continue
    pairs.push([
      index,
      { slotKey: TWIN_2D_STATUS_BINDING_KEY, entityId, entitySlot: '' },
    ])
  }
  return seatsByIndex(pairs)
}

/** 收集连线读数缝合结果对应的实际行顺序并核对全部子槽位行号一致。 */
function consumedEdgeSeats(): RowSeat[] {
  const pairs: [number, RowSeat][] = []
  for (const [entityId, reading] of Object.entries(LIVE.edges)) {
    const index = markIndex(reading.active, 'a')
    expect(markIndex(reading.direction, 'd')).toBe(index)
    expect(markIndex(reading.value, 'w')).toBe(index)
    if (index === null) continue
    pairs.push([
      index,
      { slotKey: TWIN_2D_EDGE_BINDING_KEY, entityId, entitySlot: '' },
    ])
  }
  return seatsByIndex(pairs)
}

/** 验证测试样例本身产出了非空且非等分布的绑定行集合。 */
describe('扫描器自检：样例真的产出了足够多的行', () => {
  /** 验证预期与实际绑定行总数均大于十行。 */
  it('手写期望与实际行数都在十行以上，三条断言才不是空转', () => {
    expect(EXPECTED.length).toBeGreaterThan(10)
    expect(twin2dBindingRows(CONFIG).length).toBeGreaterThan(10)
  })

  /** 验证三类数组槽均有绑定行且各节点有效槽位数不等。 */
  it('三个数组槽各自都有行，且节点的槽位数彼此不等', () => {
    const counts = twin2dRowCounts(CONFIG)

    expect(Object.values(counts).every((count) => count > 0)).toBe(true)
    expect([
      expectedOf(TWIN_2D_NODE_BINDING_KEY).filter(
        (seat) => seat.entityId === 'n1',
      ).length,
      expectedOf(TWIN_2D_NODE_BINDING_KEY).filter(
        (seat) => seat.entityId === 'n2',
      ).length,
      expectedOf(TWIN_2D_NODE_BINDING_KEY).filter(
        (seat) => seat.entityId === 'n3',
      ).length,
    ]).toEqual([3, 4, 1])
  })
})

/** 验证绑定行推导与运行时数据缝合遵循同一顺序。 */
describe('行序与缝合消费的顺序同源', () => {
  /** 验证行推导结果与预期行序逐行一致。 */
  it('行推导给出的落点与手写期望逐行相同', () => {
    expect(
      twin2dBindingRows(CONFIG).map((row) => ({
        slotKey: row.slotKey,
        entityId: row.entityId,
        entitySlot: row.entitySlot,
      })),
    ).toEqual(EXPECTED)
  })

  /** 验证节点读数缝合落点与预期节点行序一致。 */
  it('节点读数缝到的槽位与行推导逐行相同', () => {
    expect(consumedNodeSeats()).toEqual(expectedOf(TWIN_2D_NODE_BINDING_KEY))
  })

  /** 验证节点状态缝合落点与预期状态行序一致。 */
  it('节点状态缝到的节点与行推导逐行相同', () => {
    expect(consumedStatusSeats()).toEqual(
      expectedOf(TWIN_2D_STATUS_BINDING_KEY),
    )
  })

  /** 验证连线各子槽缝合落点与预期连线行序一致。 */
  it('连线三个子槽缝到的连线与行推导逐行相同', () => {
    expect(consumedEdgeSeats()).toEqual(expectedOf(TWIN_2D_EDGE_BINDING_KEY))
  })

  /** 验证全部三类槽合并后的缝合顺序与行推导结果完全一致。 */
  it('三个槽合起来看，缝合消费到的顺序与行推导整条相同', () => {
    const declared = twin2dBindingRows(CONFIG).map((row) => ({
      slotKey: row.slotKey,
      entityId: row.entityId,
      entitySlot: row.entitySlot,
    }))

    expect([
      ...consumedNodeSeats(),
      ...consumedStatusSeats(),
      ...consumedEdgeSeats(),
    ]).toEqual(declared)
  })

  /** 验证每类槽内部的行号按从零开始的连续序号递增。 */
  it('行号自己也对得上：第 i 行的 index 就是 i', () => {
    const rows = twin2dBindingRows(CONFIG)
    const byKey = new Map<string, number[]>()
    for (const row of rows) {
      byKey.set(row.slotKey, [...(byKey.get(row.slotKey) ?? []), row.index])
    }

    for (const [slotKey, indexes] of byKey) {
      expect(indexes).toEqual(expectedOf(slotKey).map((_seat, at) => at))
    }
  })
})

/** 验证行数表和行名表与绑定行推导结果保持同步。 */
describe('行数表与行名表跟着同一份行走', () => {
  /** 验证行数表逐项匹配按槽位键分组的绑定行计数。 */
  it('三个槽的行数与按 slotKey 分组的条数逐项相等', () => {
    const rows = twin2dBindingRows(CONFIG)
    const counts = twin2dRowCounts(CONFIG)

    expect(counts).toEqual({
      [TWIN_2D_NODE_BINDING_KEY]: rows.filter(
        (row) => row.slotKey === TWIN_2D_NODE_BINDING_KEY,
      ).length,
      [TWIN_2D_STATUS_BINDING_KEY]: rows.filter(
        (row) => row.slotKey === TWIN_2D_STATUS_BINDING_KEY,
      ).length,
      [TWIN_2D_EDGE_BINDING_KEY]: rows.filter(
        (row) => row.slotKey === TWIN_2D_EDGE_BINDING_KEY,
      ).length,
    })
    expect(Object.values(counts).reduce((sum, one) => sum + one, 0)).toBe(
      rows.length,
    )
  })

  /** 验证行名表键集合与全部唯一 fieldKey 集合一致。 */
  it('行名表的键集合与全部行的 fieldKey 集合逐项相等', () => {
    const rows = twin2dBindingRows(CONFIG)
    const fieldKeys = rows.map((row) => row.fieldKey)

    expect(Object.keys(twin2dRowLabels(CONFIG)).sort()).toEqual(
      [...fieldKeys].sort(),
    )
    expect(new Set(fieldKeys).size).toBe(rows.length)
  })

  /** 验证行名表各条目的实体标识与对应绑定行一致。 */
  it('行名表每一条的实体 id 与那一行的实体逐条相同', () => {
    const labels = twin2dRowLabels(CONFIG)

    expect(
      twin2dBindingRows(CONFIG).map((row) => labels[row.fieldKey]?.id ?? ''),
    ).toEqual(EXPECTED.map((seat) => seat.entityId))
  })
})

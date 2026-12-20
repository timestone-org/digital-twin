/**
 * @fileoverview 测试 2D 孪生绑定值到节点槽位、节点状态与连线数据的缝合逻辑。
 */
import { describe, expect, it } from 'vitest'

import { twin2dBindingRows } from '../src/bindingRows'
import { twin2dValues } from '../src/bindingValues'
import { normalizeTwin2dConfig } from '../src/normalize'

/**
 * 构造引用指定槽键的文本图元。
 * @param slot 槽位键
 */
function txt(slot: string) {
  return { id: `t-${slot}`, kind: 'txt', src: { kind: 'slot', slot } }
}

/** 测试槽位配置规格。 */
interface SlotSpec {
  key: string
  label?: string
  unit?: string
  precision?: number
  placeholder?: string
  kind?: string
  expr?: unknown
}

/**
 * 构造每个槽位均被文本图元引用的测试样式。
 * @param id 样式 id
 * @param slots 槽位规格列表
 */
function style(id: string, slots: readonly SlotSpec[]) {
  return { id, slots, prims: slots.map((slot) => txt(slot.key)) }
}

// 双节点单连线测试基准配置
const CONFIG = normalizeTwin2dConfig({
  styles: [
    style('s1', [
      { key: 'temp', label: '温度', unit: '℃' },
      { key: 'flow', label: '流量', unit: 'm³/h', placeholder: '未接' },
    ]),
  ],
  nodes: [
    { id: 'n1', styleId: 's1', label: '锅炉房' },
    { id: 'n2', styleId: 's1', label: '换热站' },
  ],
  edges: [{ id: 'e1', from: { nodeId: 'n1' }, to: { nodeId: 'n2' } }],
})

/** 验证三类绑定值各自缝回对应实体。 */
describe('三个槽各自缝回实体', () => {
  const values = twin2dValues(CONFIG, {
    nodeValues: [{ value: 60 }, { value: 12 }, { value: 55 }, { value: 9 }],
    nodeStatus: [{ status: 1 }, { status: 3 }],
    edgeValues: [{ active: true, direction: -1, value: 42 }],
  })

  /** 验证节点读数按文档序落回各自槽位。 */
  it('节点读数按「节点 × 槽位」扁平的行序落回各自的槽位', () => {
    expect([...(values.slots['n1'] ?? [])]).toEqual([
      ['temp', 60],
      ['flow', 12],
    ])
    expect([...(values.slots['n2'] ?? [])]).toEqual([
      ['temp', 55],
      ['flow', 9],
    ])
  })

  /** 验证节点状态按文档序原样落回节点。 */
  it('状态按节点文档序落回节点，原值不做任何归一', () => {
    expect(values.status).toEqual({ n1: 1, n2: 3 })
  })

  /** 验证连线三个子槽一起缝回对应连线。 */
  it('连线三个子槽一起落回同一条连线', () => {
    expect(values.edges).toEqual({
      e1: { active: true, direction: -1, value: 42 },
    })
  })

  /** 验证空输入返回空结果表。 */
  it('一袋值都没给时三张表都是空的，而不是造出一堆空条目', () => {
    const empty = twin2dValues(CONFIG, {})

    expect(empty.slots).toEqual({})
    expect(empty.status).toEqual({})
    expect(empty.edges).toEqual({})
  })
})

/** 验证空行、缺字段、非法类型与非有限值的处理。 */
describe('索引留空的行', () => {
  /** 验证空行不会挤占或前移后续实体的读数。 */
  it('空着的行不让其后的读数整体前移', () => {
    const values = twin2dValues(CONFIG, {
      nodeValues: [null, undefined, { value: 55 }],
    })

    expect(values.slots['n1']).toBeUndefined()
    expect([...(values.slots['n2'] ?? [])]).toEqual([['temp', 55]])
  })

  /** 验证缺少目标子槽的行按未接数据处理。 */
  it('行给了却没给那个子槽，按没接数据处理', () => {
    const values = twin2dValues(CONFIG, { nodeValues: [{}, { value: 12 }] })

    expect([...(values.slots['n1'] ?? [])]).toEqual([['flow', 12]])
  })

  /** 验证非对象行按未接数据处理。 */
  it('行不是对象一律按没接数据处理', () => {
    const values = twin2dValues(CONFIG, {
      nodeValues: ['60'],
      nodeStatus: [7],
    })

    expect(values.slots).toEqual({})
    expect(values.status).toEqual({})
  })

  /** 验证非有限数值被视为空值。 */
  it('非有限数按没有值处理', () => {
    const values = twin2dValues(CONFIG, {
      nodeValues: [{ value: Number.NaN }, { value: Number.POSITIVE_INFINITY }],
    })

    expect(values.slots).toEqual({})
  })

  /** 验证数字 0 被正确保留为有效值。 */
  it('显式的 0 是有值，与没接数据分得开', () => {
    const values = twin2dValues(CONFIG, {
      nodeValues: [{ value: 0 }],
      nodeStatus: [{ status: 0 }],
    })

    expect(values.slots['n1']?.get('temp')).toBe(0)
    expect(values.status).toEqual({ n1: 0 })
  })
})

/** 验证缝合结果与绑定行列表共享一致的文档序。 */
describe('行序与缝合同源', () => {
  const MIXED = normalizeTwin2dConfig({
    styles: [
      style('two', [{ key: 'a' }, { key: 'b' }]),
      style('three', [{ key: 'x' }, { key: 'y' }, { key: 'z' }]),
    ],
    nodes: [
      { id: 'n1', styleId: 'two' },
      { id: 'n2', styleId: 'three' },
      { id: 'n3', styleId: 'two' },
    ],
  })

  const rows = twin2dBindingRows(MIXED).filter(
    (row) => row.slotKey === 'nodeValues',
  )
  const values = twin2dValues(MIXED, {
    nodeValues: rows.map((_, index) => ({ value: index })),
  })

  /** 验证每行读数精确对应行定义中的节点与槽位。 */
  it('第 i 行的读数缝到的正是这一行记着的那个节点与槽位', () => {
    expect(rows).toHaveLength(7)
    expect(
      rows.map((row) => values.slots[row.entityId]?.get(row.entitySlot)),
    ).toEqual(rows.map((row) => row.index))
  })

  /** 验证缝合读数总数与绑定行数一致。 */
  it('缝出来的读数条数与行数相等：没有两行挤进同一个槽位', () => {
    const stitched = Object.values(values.slots).reduce(
      (sum, slots) => sum + slots.size,
      0,
    )

    expect(stitched).toBe(rows.length)
  })
})

/** 验证派生槽的求值与占位规则。 */
describe('派生槽', () => {
  const sum = {
    kind: 'sum',
    of: [
      { kind: 'slot', slot: 'temp' },
      { kind: 'slot', slot: 'flow' },
    ],
  }
  const DERIVED = normalizeTwin2dConfig({
    styles: [
      style('s1', [
        { key: 'temp' },
        { key: 'flow' },
        { key: 'total', kind: 'derived', expr: sum },
        {
          key: 'double',
          kind: 'derived',
          expr: { kind: 'scale', of: { kind: 'slot', slot: 'total' }, by: 2 },
        },
      ]),
    ],
    nodes: [{ id: 'n1', styleId: 's1' }],
  })

  /** 验证派生槽就地求值并写入读数表。 */
  it('派生槽就地求值，与实时槽摆在同一张读数表里', () => {
    const values = twin2dValues(DERIVED, {
      nodeValues: [{ value: 60 }, { value: 12 }],
    })

    expect(values.slots['n1']?.get('total')).toBe(72)
  })

  /** 验证派生槽不占用绑定行。 */
  it('派生槽自己不占行：两个实时槽就只有两行', () => {
    const rows = twin2dBindingRows(DERIVED).filter(
      (row) => row.slotKey === 'nodeValues',
    )

    expect(rows.map((row) => row.entitySlot)).toEqual(['temp', 'flow'])
  })

  /** 验证缺少操作数时派生槽不产生值。 */
  it('算式缺一个操作数时那一格干脆没有值', () => {
    const values = twin2dValues(DERIVED, { nodeValues: [{ value: 60 }] })

    expect(values.slots['n1']?.has('total')).toBe(false)
  })

  /** 验证派生槽不依赖其他派生槽的值。 */
  it('派生槽只读实时槽，引另一个派生槽求不出值', () => {
    const values = twin2dValues(DERIVED, {
      nodeValues: [{ value: 60 }, { value: 12 }],
    })

    expect(values.slots['n1']?.has('double')).toBe(false)
  })

  /** 验证字符串拼接算子使用各槽位的单位与精度格式化。 */
  it('join 一档按各自槽位的单位与精度拼串', () => {
    const JOINED = normalizeTwin2dConfig({
      styles: [
        style('s1', [
          { key: 'temp', unit: '℃', precision: 1 },
          { key: 'level', unit: '%', precision: 0 },
          {
            key: 'reading',
            kind: 'derived',
            expr: {
              kind: 'join',
              of: [
                { kind: 'slot', slot: 'temp' },
                { kind: 'slot', slot: 'level' },
              ],
              sep: ' · ',
            },
          },
        ]),
      ],
      nodes: [{ id: 'n1', styleId: 's1' }],
    })
    const values = twin2dValues(JOINED, {
      nodeValues: [{ value: 100 }, { value: 0 }],
    })

    expect(values.slots['n1']?.get('reading')).toBe('100.0℃ · 0%')
  })
})

/** 验证 readSlot 对槽位口径与读数的读取行为。 */
describe('按槽键取口径与读数', () => {
  /** 验证已绑定槽位返回口径和读数。 */
  it('绑上了的槽给口径加读数', () => {
    const values = twin2dValues(CONFIG, { nodeValues: [{ value: 60 }] })
    const read = values.readSlot('n1', 'temp')

    expect(read?.value).toBe(60)
    expect(read?.slot.unit).toBe('℃')
  })

  /** 验证已声明但未绑定的槽位返回空值与槽位口径。 */
  it('声明了没绑上的槽给的是空读数，不是整条没有', () => {
    const read = twin2dValues(CONFIG, {}).readSlot('n1', 'flow')

    expect(read?.value).toBeNull()
    expect(read?.slot.placeholder).toBe('未接')
  })

  /** 验证未声明槽位或不存在节点返回 null。 */
  it('这个节点没声明的槽给 null，节点本身不在册也给 null', () => {
    const values = twin2dValues(CONFIG, {})

    expect(values.readSlot('n1', 'nope')).toBeNull()
    expect(values.readSlot('nope', 'temp')).toBeNull()
  })
})

/** 验证不同样式来源下的槽位表合并与缝合。 */
describe('槽位表从哪儿来', () => {
  /** 验证内置预置样式节点能正常缝合绑定值。 */
  it('样式落在预置库里的节点照样缝得上', () => {
    const config = normalizeTwin2dConfig({
      nodes: [{ id: 'n1', styleId: 'solar-source' }],
    })
    const rows = twin2dBindingRows(config).filter(
      (row) => row.slotKey === 'nodeValues',
    )
    const values = twin2dValues(config, {
      nodeValues: rows.map((_, index) => ({ value: index })),
    })

    expect(rows.length).toBeGreaterThan(0)
    expect(
      rows.map((row) => values.slots[row.entityId]?.get(row.entitySlot)),
    ).toEqual(rows.map((row) => row.index))
  })

  /** 验证节点追加槽位参与缝合且同键以样式口径为准。 */
  it('节点追加的槽位一起缝，同键以样式那一份的口径为准', () => {
    const config = normalizeTwin2dConfig({
      styles: [style('s1', [{ key: 'temp', unit: '℃' }])],
      nodes: [
        {
          id: 'n1',
          styleId: 's1',
          slots: [{ key: 'temp', unit: 'K' }, { key: 'extra' }],
          layers: [txt('extra')],
        },
      ],
    })
    const values = twin2dValues(config, {
      nodeValues: [{ value: 60 }, { value: 7 }],
    })

    expect([...(values.slots['n1'] ?? [])]).toEqual([
      ['temp', 60],
      ['extra', 7],
    ])
    expect(values.readSlot('n1', 'temp')?.slot.unit).toBe('℃')
  })

  /** 验证样式缺失节点不生成读数但保留状态和自有槽位口径。 */
  it('样式悬空的节点产不出读数行，状态行照旧', () => {
    const config = normalizeTwin2dConfig({
      nodes: [
        {
          id: 'n1',
          styleId: 'nope',
          slots: [{ key: 'own', placeholder: '自带' }],
        },
      ],
    })
    const values = twin2dValues(config, {
      nodeValues: [{ value: 60 }],
      nodeStatus: [{ status: 2 }],
    })

    expect(values.slots).toEqual({})
    expect(values.status).toEqual({ n1: 2 })
    expect(values.readSlot('n1', 'own')?.slot.placeholder).toBe('自带')
  })
})

/** 验证连线三个子槽的部分绑定与全空处理。 */
describe('连线的三个子槽', () => {
  /** 验证仅绑定单个子槽时其余子槽补 null。 */
  it('只绑一个子槽也进表，另外两个给 null', () => {
    const flowOnly = twin2dValues(CONFIG, { edgeValues: [{ direction: -1 }] })
    const activeOnly = twin2dValues(CONFIG, { edgeValues: [{ active: true }] })

    expect(flowOnly.edges).toEqual({
      e1: { active: null, direction: -1, value: null },
    })
    expect(activeOnly.edges).toEqual({
      e1: { active: true, direction: null, value: null },
    })
  })

  /** 验证三个子槽均未绑定时不写入连线表。 */
  it('三个子槽一个都没绑的连线不进表', () => {
    const values = twin2dValues(CONFIG, { edgeValues: [{}] })

    expect(values.edges).toEqual({})
  })
})

// 与 Object 原型属性同名的实体 id 列表
const PROTO_NAMES: readonly string[] = [
  'constructor',
  'toString',
  'valueOf',
  '__proto__',
]

/** 验证实体 id 与原型链属性同名时的安全读写。 */
describe('实体 id 撞上原型链上的名字', () => {
  const config = normalizeTwin2dConfig({
    styles: [style('s1', [{ key: 'temp' }])],
    nodes: PROTO_NAMES.map((id) => ({ id, styleId: 's1' })),
    edges: [
      {
        id: 'constructor',
        from: { nodeId: 'constructor' },
        to: { nodeId: 'toString' },
      },
      {
        id: 'valueOf',
        from: { nodeId: 'valueOf' },
        to: { nodeId: '__proto__' },
      },
    ],
  })
  const values = twin2dValues(config, {
    nodeValues: PROTO_NAMES.map((_, index) => ({ value: index })),
    nodeStatus: PROTO_NAMES.map((_, index) => ({ status: index })),
    edgeValues: [{ active: true }, { active: false }],
  })

  /** 验证三张结果表均为无原型对象。 */
  it('三张表都是无原型的，`constructor` 这类键取不到原型链上的函数', () => {
    expect(Object.getPrototypeOf(values.slots)).toBeNull()
    expect(Object.getPrototypeOf(values.status)).toBeNull()
    expect(Object.getPrototypeOf(values.edges)).toBeNull()
  })

  /** 验证原型同名节点可正确读写各自读数与状态。 */
  it.each(PROTO_NAMES)('叫 %s 的节点取到的是它自己那份读数与状态', (id) => {
    expect(values.slots[id]?.get('temp')).toBe(PROTO_NAMES.indexOf(id))
    expect(values.status[id]).toBe(PROTO_NAMES.indexOf(id))
    expect(Object.hasOwn(values.slots, id)).toBe(true)
    expect(Object.hasOwn(values.status, id)).toBe(true)
  })

  /** 验证原型同名连线可正确读取自身数据。 */
  it('连线表同样按 id 取到自己那条', () => {
    expect(values.edges['constructor']?.active).toBe(true)
    expect(values.edges['valueOf']?.active).toBe(false)
  })

  /** 验证缺失的原型同名键返回 undefined。 */
  it('取一个不在表里的同名键给 undefined，而不是一个函数', () => {
    const empty = twin2dValues(config, {})

    for (const name of PROTO_NAMES) {
      expect(empty.slots[name]).toBeUndefined()
      expect(empty.status[name]).toBeUndefined()
      expect(empty.edges[name]).toBeUndefined()
      expect(values.edges[name] ?? null).not.toBeInstanceOf(Function)
    }
  })

  /** 验证 readSlot 可读取原型同名节点的口径与读数。 */
  it('按 id 取口径与读数照旧取得到', () => {
    expect(values.readSlot('__proto__', 'temp')?.value).toBe(3)
  })
})

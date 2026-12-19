/**
 * @fileoverview 守绑定求值：数组槽展开回行数组、定值变换与 enum 映射按声明生效、
 * 派生槽迭代求解（派生可以引用派生）、成环诚实给 null 并说出原因，
 * 以及取不到的槽**不注入值**——空值冒充「没数据」正是本仓要消灭的静默故障。
 * 时序槽那一段守的是同一条：序列缺席、序列为空、序列取不到三种情况在屏上
 * 必须长得不一样，且序列与末值永远同一个换算口径。
 */
import type { BindingSpec, ModuleSlotMeta } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import { computeModuleStatus } from '../src/moduleStatus'
import {
  computeModuleValues,
  injectFieldValue,
  pointsFieldKeyOf,
  resolveBindingSpec,
  type BindingSlot,
  type BindingValueReader,
} from '../src/moduleValues'
import { fakeBinding } from '../src/testing/fixtures'

const ROWS_SPEC: BindingSpec = {
  key: 'rows',
  label: '行',
  dataType: 'number',
  isArray: true,
  arrayFields: [{ key: 'value', label: '数值', dataType: 'number' }],
}

const MODE_SPEC: BindingSpec = {
  key: 'mode',
  label: '状态',
  dataType: 'enum',
  enumMap: { 0: '停机', 1: '运行' },
}

describe('按需标量的时间与派生元数据', () => {
  it('台账时刻保留给展示，及其多层派生都不计作实时采样', () => {
    const bindings = [
      fakeBinding({ id: 'a', fieldKey: 'a', sourceKind: 'dataset' }),
      fakeBinding({
        id: 'b',
        fieldKey: 'b',
        sourceKind: 'computed',
        computeJson: { op: 'sum', inputs: ['a'] },
      }),
    ]
    const result = computeModuleValues({
      specs: [],
      bindings,
      read: (binding, siblings) =>
        binding.fieldKey === 'a'
          ? {
              state: 'ok',
              value: 8,
              timestampMs: 100,
              dependsOnRealtime: false,
              isStale: true,
            }
          : { state: 'ok', value: siblings.a },
    })
    expect(result.tally.sampled).toBe(0)
    expect(result.valueTimeMs).toBe(100)
    expect(result.slots.b).toEqual({
      state: 'ok',
      timestampMs: 100,
      dependsOnRealtime: false,
      isStale: true,
    })
    expect(
      computeModuleStatus({
        unboundRequiredCount: 0,
        tally: result.tally,
        connectionState: 'closed',
      }),
    ).toBe('connected')
  })
})

/** 按槽键给定结果的读取器；没给的槽当作还在等首帧。 */
function readerOf(slots: Record<string, BindingSlot>): BindingValueReader {
  return (binding) => slots[binding.fieldKey] ?? { state: 'pending' }
}

describe('注入袋', () => {
  it('普通槽键直写', () => {
    const values: Record<string, unknown> = {}

    injectFieldValue(values, 'power', 12)

    expect(values).toEqual({ power: 12 })
  })

  it('数组槽展开成行对象数组', () => {
    const values: Record<string, unknown> = {}

    injectFieldValue(values, 'rows[0].value', 1)
    injectFieldValue(values, 'rows[1].value', 2)
    injectFieldValue(values, 'rows[0].label', '一号机')

    expect(values).toEqual({
      rows: [{ value: 1, label: '一号机' }, { value: 2 }],
    })
  })

  it('不带子键的数组槽直接落在行上', () => {
    const values: Record<string, unknown> = {}

    injectFieldValue(values, 'rows[0]', 5)

    expect(values).toEqual({ rows: [5] })
  })
})

describe('槽声明的解析', () => {
  it('数组行的子槽解析到行内声明', () => {
    expect(resolveBindingSpec([ROWS_SPEC], 'rows[3].value')?.dataType).toBe(
      'number',
    )
  })

  it('不带子键时解析到数组槽本身', () => {
    expect(resolveBindingSpec([ROWS_SPEC], 'rows[3]')?.key).toBe('rows')
  })

  it('清单里没有这个槽就是没有', () => {
    expect(resolveBindingSpec([ROWS_SPEC], 'ghost')).toBeUndefined()
  })
})

describe('取到的值', () => {
  it('定值变换按乘、加、取整的次序生效', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({
          id: 'b1',
          fieldKey: 'power',
          sourceKind: 'opcua',
          transformJson: { scale: 0.1, offset: 1, round: 2 },
        }),
      ],
      read: readerOf({ power: { state: 'ok', value: 123.456 } }),
    })

    expect(result.values).toEqual({ power: 13.35 })
  })

  it('没写取整位数就不取整，乘加照做', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({
          id: 'b1',
          fieldKey: 'power',
          sourceKind: 'opcua',
          transformJson: { scale: 3 },
        }),
      ],
      read: readerOf({ power: { state: 'ok', value: 1.5 } }),
    })

    expect(result.values).toEqual({ power: 4.5 })
  })

  it('字符串数值不参与变换：后端的精确小数是字符串，转成数再算是有损的', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({
          id: 'b1',
          fieldKey: 'flow',
          sourceKind: 'opcua',
          transformJson: { scale: 2 },
        }),
      ],
      read: readerOf({ flow: { state: 'ok', value: '12.345' } }),
    })

    expect(result.values).toEqual({ flow: '12.345' })
  })

  it('enum 槽按清单的映射换成语义值，映射外的数值原样保留', () => {
    const read = readerOf({
      mode: { state: 'ok', value: 1 },
      spare: { state: 'ok', value: 7 },
    })

    const result = computeModuleValues({
      specs: [MODE_SPEC, { ...MODE_SPEC, key: 'spare' }],
      bindings: [
        fakeBinding({ id: 'b1', fieldKey: 'mode', sourceKind: 'opcua' }),
        fakeBinding({ id: 'b2', fieldKey: 'spare', sourceKind: 'opcua' }),
      ],
      read,
    })

    expect(result.values).toEqual({ mode: '运行', spare: 7 })
  })

  it('取最新的采样时刻，几条绑定里取最大的那个', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({ id: 'b1', fieldKey: 'a', sourceKind: 'opcua' }),
        fakeBinding({ id: 'b2', fieldKey: 'b', sourceKind: 'opcua' }),
      ],
      read: readerOf({
        a: { state: 'ok', value: 1, timestampMs: 100 },
        b: { state: 'ok', value: 2, timestampMs: 300 },
      }),
    })

    expect(result.valueTimeMs).toBe(300)
  })

  it('一条时刻都没有时是 null，不拿当前墙钟顶替', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({ id: 'b1', fieldKey: 'a', sourceKind: 'static' }),
      ],
      read: readerOf({ a: { state: 'ok', value: 1 } }),
    })

    expect(result.valueTimeMs).toBeNull()
  })
})

describe('取不到的槽', () => {
  it('失败的槽不注入值，原因逐槽记下来', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({ id: 'b1', fieldKey: 'power', sourceKind: 'archive' }),
      ],
      read: readerOf({
        power: { state: 'error', message: '归档服务超时' },
      }),
    })

    expect(result.values).toEqual({})
    expect(result.errors).toEqual({ power: '归档服务超时' })
    expect(result.tally).toEqual({
      bound: 1,
      ok: 0,
      sampled: 0,
      empty: 0,
      pending: 0,
      error: 1,
    })
  })

  it('等首帧的槽既不注入值也不算失败', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({ id: 'b1', fieldKey: 'power', sourceKind: 'opcua' }),
      ],
      read: readerOf({}),
    })

    expect(result.values).toEqual({})
    expect(result.tally.pending).toBe(1)
  })

  it('很久没变的值照常注入，也照常算成取到了', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({ id: 'b1', fieldKey: 'power', sourceKind: 'opcua' }),
      ],
      read: readerOf({
        power: { state: 'ok', value: 42, timestampMs: 1_700_000_000_000 },
      }),
    })

    expect(result.values).toEqual({ power: 42 })
    expect(result.tally.ok).toBe(1)
    expect(result.tally.sampled).toBe(1)
    expect(result.valueTimeMs).toBe(1_700_000_000_000)
  })

  it('⚠ 带采样时刻的才计进 sampled：常量槽通道断了也不会过期', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({ id: 'b1', fieldKey: 'title', sourceKind: 'static' }),
      ],
      read: readerOf({ title: { state: 'ok', value: '一号线' } }),
    })

    expect(result.tally.ok).toBe(1)
    expect(result.tally.sampled).toBe(0)
  })

  it('取到空值的槽不计进 sampled：屏上没有它可显示的东西', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({ id: 'b1', fieldKey: 'power', sourceKind: 'opcua' }),
      ],
      read: readerOf({ power: { state: 'ok', value: null, timestampMs: 17 } }),
    })

    expect(result.tally.sampled).toBe(0)
  })

  it('取到的空值算「绑了但没有值」，不算取不到', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({ id: 'b1', fieldKey: 'power', sourceKind: 'opcua' }),
      ],
      read: readerOf({ power: { state: 'ok', value: null } }),
    })

    expect(result.values).toEqual({ power: null })
    expect(result.tally.empty).toBe(1)
    expect(result.tally.error).toBe(0)
  })
})

/** 只认识 sum 与 product 的读取器：派生槽用兄弟值算，缺输入就诚实给 null。 */
const arithmeticReader: BindingValueReader = (binding, siblings) => {
  const spec = binding.computeJson
  if (spec === null) {
    return { state: 'ok', value: binding.staticValueJson }
  }
  const numbers = spec.inputs
    .map((key) => siblings[key])
    .filter((value): value is number => typeof value === 'number')
  if (numbers.length !== spec.inputs.length) return { state: 'ok', value: null }
  const seed = spec.op === 'sum' ? 0 : 1
  return {
    state: 'ok',
    value: numbers.reduce(
      (total, value) => (spec.op === 'sum' ? total + value : total * value),
      seed,
    ),
  }
}

describe('逐槽结论', () => {
  it('三档各记一条，键就是 fieldKey', () => {
    const bindings = [
      fakeBinding({ id: 'b1', fieldKey: 'a', sourceKind: 'opcua' }),
      fakeBinding({ id: 'b2', fieldKey: 'b', sourceKind: 'opcua' }),
      fakeBinding({ id: 'b3', fieldKey: 'c', sourceKind: 'opcua' }),
    ]

    const result = computeModuleValues({
      specs: [],
      bindings,
      read: readerOf({
        a: { state: 'ok', value: 1, timestampMs: 1700 },
        b: { state: 'error', message: '快照读不到' },
      }),
    })

    expect(result.slots).toEqual({
      a: { state: 'ok', timestampMs: 1700 },
      b: { state: 'error', message: '快照读不到' },
      c: { state: 'pending' },
    })
  })

  it('没配来源的槽压根不在里面——「没接」与「接了取不到」因此分得开', () => {
    const result = computeModuleValues({
      specs: [ROWS_SPEC],
      bindings: [],
      read: readerOf({}),
    })

    expect(result.slots).toEqual({})
  })

  it('没有采样时刻时不编一个：那一列是判断现场动没动的唯一依据', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({ id: 'b1', fieldKey: 'a', sourceKind: 'static' }),
      ],
      read: readerOf({ a: { state: 'ok', value: 7 } }),
    })

    expect(result.slots.a).toEqual({ state: 'ok' })
  })
})

describe('派生槽', () => {
  it('多层派生继承最早采样时刻与任一输入的陈旧标记', () => {
    const bindings = [
      fakeBinding({ id: 'source', fieldKey: 'source', sourceKind: 'opcua' }),
      fakeBinding({ id: 'fresh', fieldKey: 'fresh', sourceKind: 'opcua' }),
      fakeBinding({
        id: 'constant',
        fieldKey: 'constant',
        sourceKind: 'static',
        staticValueJson: 1,
      }),
      fakeBinding({
        id: 'effect',
        fieldKey: 'effect',
        sourceKind: 'computed',
        computeJson: { op: 'sum', inputs: ['middle', 'constant'] },
      }),
      fakeBinding({
        id: 'middle',
        fieldKey: 'middle',
        sourceKind: 'computed',
        computeJson: { op: 'sum', inputs: ['source', 'fresh'] },
      }),
    ]
    const read: BindingValueReader = (binding, siblings) => {
      if (binding.fieldKey === 'source')
        return { state: 'ok', value: 1, timestampMs: 100, isStale: true }
      if (binding.fieldKey === 'fresh')
        return { state: 'ok', value: 2, timestampMs: 300 }
      return arithmeticReader(binding, siblings)
    }
    const result = computeModuleValues({ specs: [], bindings, read })
    expect(result.values).toEqual({
      source: 1,
      fresh: 2,
      constant: 1,
      middle: 3,
      effect: 4,
    })
    expect(result.slots.middle).toEqual({
      state: 'ok',
      timestampMs: 100,
      isStale: true,
    })
    expect(result.slots.effect).toEqual({
      state: 'ok',
      timestampMs: 100,
      isStale: true,
    })
    expect(result.slots.constant).toEqual({ state: 'ok' })
    expect(result.valueTimeMs).toBe(300)
  })

  it('纯常量的多层派生不生成采样时刻或陈旧标记', () => {
    const result = computeModuleValues({
      specs: [],
      read: arithmeticReader,
      bindings: [
        fakeBinding({
          id: 'constant',
          fieldKey: 'constant',
          sourceKind: 'static',
          staticValueJson: 1,
        }),
        fakeBinding({
          id: 'middle',
          fieldKey: 'middle',
          sourceKind: 'computed',
          computeJson: { op: 'sum', inputs: ['constant'] },
        }),
        fakeBinding({
          id: 'effect',
          fieldKey: 'effect',
          sourceKind: 'computed',
          computeJson: { op: 'sum', inputs: ['middle'] },
        }),
      ],
    })
    expect(result.slots).toEqual({
      constant: { state: 'ok' },
      middle: { state: 'ok' },
      effect: { state: 'ok' },
    })
    expect(result.tally.sampled).toBe(0)
    expect(result.valueTimeMs).toBeNull()
  })

  it('继承输入时保留读取器的序列、触顶方向和已有采样时刻', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({ id: 'source', fieldKey: 'source', sourceKind: 'opcua' }),
        fakeBinding({
          id: 'rows[0].value',
          fieldKey: 'rows[0].value',
          sourceKind: 'computed',
          computeJson: { op: 'sum', inputs: ['source'] },
        }),
      ],
      read: readerOf({
        source: { state: 'ok', value: 1, timestampMs: 100, isStale: true },
        'rows[0].value': {
          state: 'ok',
          value: 9,
          timestampMs: 50,
          points: [{ t: 20, v: 9 }],
          isTruncated: true,
          truncatedSide: 'early',
          isStale: false,
        },
      }),
    })
    expect(result.slots['rows[0].value']).toEqual({
      state: 'ok',
      timestampMs: 50,
      isStale: true,
      isTruncated: true,
      truncatedSide: 'early',
    })
    expect(result.values).toEqual({
      source: 1,
      rows: [{ value: 9, valuePoints: [{ t: 20, v: 9 }] }],
    })
  })

  it('读取器的派生失败和等待状态不被输入元数据改成成功', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({ id: 'source', fieldKey: 'source', sourceKind: 'opcua' }),
        fakeBinding({
          id: 'failed',
          fieldKey: 'failed',
          sourceKind: 'computed',
          computeJson: { op: 'sum', inputs: ['source'] },
        }),
        fakeBinding({
          id: 'waiting',
          fieldKey: 'waiting',
          sourceKind: 'computed',
          computeJson: { op: 'sum', inputs: ['source'] },
        }),
      ],
      read: readerOf({
        source: { state: 'ok', value: 1, timestampMs: 100, isStale: true },
        failed: { state: 'error', message: '不可算' },
        waiting: { state: 'pending' },
      }),
    })
    expect(result.slots.failed).toEqual({ state: 'error', message: '不可算' })
    expect(result.slots.waiting).toEqual({ state: 'pending' })
    expect(result.values).toEqual({ source: 1 })
  })

  it('拿得到同节点内已求值的兄弟槽', () => {
    // ⚠ 兄弟袋是同一个对象，逐次求值就地填；要比对每次调用时的样子只能当场复制一份
    const seen: Array<Record<string, unknown>> = []
    const read: BindingValueReader = (binding, siblings) => {
      seen.push({ ...siblings })
      return arithmeticReader(binding, siblings)
    }

    computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({
          id: 'b1',
          fieldKey: 'a',
          sourceKind: 'static',
          staticValueJson: 3,
        }),
        fakeBinding({
          id: 'b2',
          fieldKey: 'total',
          sourceKind: 'computed',
          computeJson: { op: 'sum', inputs: ['a'] },
        }),
      ],
      read,
    })

    expect(seen).toEqual([{}, { a: 3 }])
  })

  it('求派生槽时向读取器传入已求值兄弟槽的状态元信息', () => {
    const seenSlots: Array<
      Readonly<Record<string, ModuleSlotMeta>> | undefined
    > = []
    const read: BindingValueReader = (binding, _siblings, siblingSlots) => {
      if (binding.fieldKey === 'a')
        return { state: 'error', message: '点位已断开' }
      if (binding.fieldKey === 'b') return { state: 'pending' }
      seenSlots.push(siblingSlots ? { ...siblingSlots } : undefined)
      return { state: 'error', message: '上游不可用' }
    }

    computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({ id: 'b1', fieldKey: 'a', sourceKind: 'opcua' }),
        fakeBinding({ id: 'b2', fieldKey: 'b', sourceKind: 'opcua' }),
        fakeBinding({
          id: 'b3',
          fieldKey: 'total',
          sourceKind: 'computed',
          computeJson: { op: 'sum', inputs: ['a', 'b'] },
        }),
      ],
      read,
    })

    expect(seenSlots).toEqual([
      {
        a: { state: 'error', message: '点位已断开' },
        b: { state: 'pending' },
      },
    ])
  })

  it('派生引用派生时按依赖迭代求解，声明顺序不影响结果', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({
          id: 'b3',
          fieldKey: 'total',
          sourceKind: 'computed',
          computeJson: { op: 'sum', inputs: ['a', 'double'] },
        }),
        fakeBinding({
          id: 'b2',
          fieldKey: 'double',
          sourceKind: 'computed',
          computeJson: { op: 'product', inputs: ['a', 'a'] },
        }),
        fakeBinding({
          id: 'b1',
          fieldKey: 'a',
          sourceKind: 'static',
          staticValueJson: 3,
        }),
      ],
      read: arithmeticReader,
    })

    expect(result.values).toEqual({ a: 3, double: 9, total: 12 })
  })

  it('成环的一圈诚实给 null，并把原因写进逐槽错误', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({
          id: 'b1',
          fieldKey: 'x',
          sourceKind: 'computed',
          computeJson: { op: 'sum', inputs: ['y'] },
        }),
        fakeBinding({
          id: 'b2',
          fieldKey: 'y',
          sourceKind: 'computed',
          computeJson: { op: 'sum', inputs: ['x'] },
        }),
      ],
      read: arithmeticReader,
    })

    expect(result.values).toEqual({ x: null, y: null })
    expect(Object.keys(result.errors)).toEqual(['x', 'y'])
    expect(result.tally.error).toBe(2)
  })

  it('引用自身的派生槽同样判为成环并报告逐槽错误', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({
          id: 'b1',
          fieldKey: 'x',
          sourceKind: 'computed',
          computeJson: { op: 'sum', inputs: ['x'] },
        }),
      ],
      read: arithmeticReader,
    })

    expect(result.values).toEqual({ x: null })
    expect(Object.keys(result.errors)).toEqual(['x'])
    expect(result.tally.error).toBe(1)
  })
})

describe('enum 映射的键口径', () => {
  it('⚠ 后端来的映射是字符串键，数值读数照样查得到', () => {
    // enum_map 在 JSON 里的键永远是字符串，这里原样模拟收到的形状
    const spec: BindingSpec = {
      key: 'mode',
      label: '状态',
      dataType: 'enum',
      enumMap: { '0': '离线', '1': '运行' },
    }
    const read = readerOf({ mode: { state: 'ok', value: 1 } })

    const result = computeModuleValues({
      specs: [spec],
      bindings: [
        fakeBinding({ id: 'b1', fieldKey: 'mode', sourceKind: 'opcua' }),
      ],
      read,
    })

    expect(result.values).toEqual({ mode: '运行' })
  })
})

/** 时序槽用的行槽：行钉在实体上，子槽 `series` 是那一行的历史序列。 */
const SERIES_SPEC: BindingSpec = {
  key: 'seriesValues',
  label: '系列',
  dataType: 'number',
  isArray: true,
  isEntityPinned: true,
  arrayFields: [
    { key: 'series', label: '曲线', dataType: 'number', isTimeSeries: true },
  ],
}

const SERIES_KEY = 'seriesValues[0].series'

/** 只配了一条时序绑定的模块，读取器给什么就求什么。 */
function computeSeries(
  slot: BindingSlot,
  transform: Parameters<typeof fakeBinding>[0]['transformJson'] = null,
) {
  return computeModuleValues({
    specs: [SERIES_SPEC],
    bindings: [
      fakeBinding({
        id: 'b1',
        fieldKey: SERIES_KEY,
        sourceKind: 'archive',
        transformJson: transform,
      }),
    ],
    read: readerOf({ [SERIES_KEY]: slot }),
  })
}

describe('时序槽的伴生序列键', () => {
  it('数组行的子槽拿到同一行的伴生键', () => {
    expect(pointsFieldKeyOf(SERIES_KEY)).toBe('seriesValues[0].seriesPoints')
  })

  it('不带子键的数组行没有伴生键：序列要跟末值同住一行', () => {
    expect(pointsFieldKeyOf('seriesValues[0]')).toBeUndefined()
  })

  it('顶层槽没有伴生键', () => {
    expect(pointsFieldKeyOf('power')).toBeUndefined()
  })
})

describe('时序槽的序列注入', () => {
  it('序列落在同一行的伴生键上，与末值并排', () => {
    const result = computeSeries({
      state: 'ok',
      value: 3,
      points: [
        { t: 1, v: 1 },
        { t: 2, v: 3 },
      ],
    })

    expect(result.values).toEqual({
      seriesValues: [
        {
          series: 3,
          seriesPoints: [
            { t: 1, v: 1 },
            { t: 2, v: 3 },
          ],
        },
      ],
    })
  })

  it('⚠ 定值变换逐点跟着走：只换末值不换曲线会让 Y 轴与末值差三个数量级', () => {
    const result = computeSeries(
      {
        state: 'ok',
        value: 101_325,
        points: [
          { t: 1, v: 101_325 },
          { t: 2, v: 99_000 },
        ],
      },
      { scale: 0.001, round: 3 },
    )

    expect(result.values).toEqual({
      seriesValues: [
        {
          series: 101.325,
          seriesPoints: [
            { t: 1, v: 101.325 },
            { t: 2, v: 99 },
          ],
        },
      ],
    })
  })

  it('序列里的非数值点原样保留，与标量那条口径一致', () => {
    const result = computeSeries(
      { state: 'ok', value: 2, points: [{ t: 1, v: '12.345' }] },
      { scale: 2 },
    )

    expect(result.values).toEqual({
      seriesValues: [{ series: 4, seriesPoints: [{ t: 1, v: '12.345' }] }],
    })
  })

  it('顶层槽的序列不注入：那会在模块目录扫描里变成一个暗键', () => {
    const result = computeModuleValues({
      specs: [],
      bindings: [
        fakeBinding({ id: 'b1', fieldKey: 'power', sourceKind: 'archive' }),
      ],
      read: readerOf({
        power: { state: 'ok', value: 3, points: [{ t: 1, v: 1 }] },
      }),
    })

    expect(result.values).toEqual({ power: 3 })
  })

  it('不带子键的数组行同样不注入序列', () => {
    const result = computeModuleValues({
      specs: [SERIES_SPEC],
      bindings: [
        fakeBinding({
          id: 'b1',
          fieldKey: 'seriesValues[0]',
          sourceKind: 'archive',
        }),
      ],
      read: readerOf({
        'seriesValues[0]': { state: 'ok', value: 3, points: [{ t: 1, v: 1 }] },
      }),
    })

    expect(result.values).toEqual({ seriesValues: [3] })
  })
})

describe('序列的三种「没有」', () => {
  it('没给序列的槽不写空数组：伴生键压根不出现', () => {
    const result = computeSeries({ state: 'ok', value: 3 })

    expect(result.values).toEqual({ seriesValues: [{ series: 3 }] })
  })

  it('取不到就落 error，一个点都不注入，整块折成取不到', () => {
    const result = computeSeries({ state: 'error', message: '这张表被删了' })

    expect(result.values).toEqual({})
    expect(result.errors).toEqual({ [SERIES_KEY]: '这张表被删了' })
    expect(
      computeModuleStatus({ unboundRequiredCount: 0, tally: result.tally }),
    ).toBe('error')
  })

  it('取到了但窗内没数据：序列是空数组、末值是空，整块折成空态', () => {
    const result = computeSeries({ state: 'ok', value: null, points: [] })

    expect(result.values).toEqual({
      seriesValues: [{ series: null, seriesPoints: [] }],
    })
    expect(result.errors).toEqual({})
    expect(result.tally.empty).toBe(1)
    expect(result.tally.error).toBe(0)
    expect(
      computeModuleStatus({ unboundRequiredCount: 0, tally: result.tally }),
    ).toBe('empty')
  })

  it('压根没绑的时序槽不是空态，是「这一格还没接数据源」', () => {
    const result = computeModuleValues({
      specs: [SERIES_SPEC],
      bindings: [],
      read: readerOf({}),
    })

    expect(result.slots).toEqual({})
    expect(
      computeModuleStatus({ unboundRequiredCount: 0, tally: result.tally }),
    ).toBe('connected')
  })
})

describe('时序槽的逐槽结论', () => {
  it('⚠ 序列槽不带采样时刻，因此不进 sampled：通道一抖不该把历史图表标成过期', () => {
    const result = computeSeries({
      state: 'ok',
      value: 3,
      points: [{ t: 1_700_000_000_000, v: 3 }],
    })

    expect(result.tally.ok).toBe(1)
    expect(result.tally.sampled).toBe(0)
    expect(result.valueTimeMs).toBeNull()
    expect(
      computeModuleStatus({
        unboundRequiredCount: 0,
        tally: result.tally,
        connectionState: 'closed',
      }),
    ).toBe('connected')
  })

  it('触顶与降级两个标记真的到了模块读得到的那一份逐槽结论里', () => {
    const result = computeSeries({
      state: 'ok',
      value: 3,
      points: [{ t: 1, v: 3 }],
      isTruncated: true,
      isStale: true,
    })

    // ⚠ 显式标成 `ModuleSlotMeta` 再逐个读：契约上少一个键时这两行 typecheck
    //   当场红，而只比对运行期对象的话，写进去了但模块读不到照样全绿
    const meta: ModuleSlotMeta | undefined = result.slots[SERIES_KEY]
    expect(meta?.isTruncated).toBe(true)
    expect(meta?.isStale).toBe(true)
    expect(meta).toEqual({ state: 'ok', isTruncated: true, isStale: true })
  })

  it('触顶砍掉的是哪一头也到得了模块，两个读侧砍的方向相反', () => {
    const result = computeSeries({
      state: 'ok',
      value: 3,
      points: [{ t: 1, v: 3 }],
      isTruncated: true,
      truncatedSide: 'late',
    })

    const meta: ModuleSlotMeta | undefined = result.slots[SERIES_KEY]
    expect(meta?.truncatedSide).toBe('late')
    expect(meta).toEqual({
      state: 'ok',
      isTruncated: true,
      truncatedSide: 'late',
    })
  })

  it('明写的 false 照样带过去：「没触顶」与「不知道有没有触顶」不是一回事', () => {
    const result = computeSeries({
      state: 'ok',
      value: 3,
      points: [{ t: 1, v: 3 }],
      isTruncated: false,
      isStale: false,
    })

    expect(result.slots[SERIES_KEY]).toEqual({
      state: 'ok',
      isTruncated: false,
      isStale: false,
    })
  })

  it('两个标记都没给时不编一个 false', () => {
    const result = computeSeries({ state: 'ok', value: 3, points: [] })

    expect(result.slots[SERIES_KEY]).toEqual({ state: 'ok' })
  })
})

describe('applyEnumMap 公开出口', () => {
  // 助手读数要与画布同一个口径：画布显示「运行」，报告里不许还是 1
  it('从包出口可取，数值按声明映射成语义值', async () => {
    const runtime = await import('../src/index')
    expect(runtime.applyEnumMap(1, MODE_SPEC)).toBe('运行')
  })

  it('映射里没有的数值、非数值与没有声明的槽原样保留', async () => {
    const { applyEnumMap } = await import('../src/index')
    expect(applyEnumMap(7, MODE_SPEC)).toBe(7)
    expect(applyEnumMap('1', MODE_SPEC)).toBe('1')
    expect(applyEnumMap(1, undefined)).toBe(1)
  })
})

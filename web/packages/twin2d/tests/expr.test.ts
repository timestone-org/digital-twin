/**
 * @fileoverview 测试派生槽表达式各算子的求值、格式化、深度限制与槽位引用收集。
 */
import { describe, expect, it } from 'vitest'

import { evalExpr, exprSlotRefs } from '../src/expr'
import type {
  Twin2dExprValue,
  Twin2dSlotFormats,
  Twin2dSlotValues,
} from '../src/expr'
import type { Twin2dSlotFormat } from '../src/format'
import type { Twin2dExpr } from '../src/typesPrim'

const NO_FORMATS: Twin2dSlotFormats = new Map() // 空槽位格式映射表

/**
 * 在不带槽位格式表的情况下对表达式求值。
 * @param expr 待求值表达式
 * @param values 槽位取值映射
 */
function evalOf(
  expr: Twin2dExpr,
  values: Twin2dSlotValues,
): Twin2dExprValue | null {
  return evalExpr(expr, values, NO_FORMATS)
}

/**
 * 构造补全默认值的测试槽位格式配置。
 * @param spec 需覆盖的格式字段
 */
function fmt(spec: Partial<Twin2dSlotFormat>): Twin2dSlotFormat {
  return {
    precision: null,
    unit: '',
    enumMap: {},
    placeholder: '—',
    format: 'auto',
    ...spec,
  }
}

/**
 * 构造槽位引用表达式节点。
 * @param key 槽位键
 */
function slot(key: string): Twin2dExpr {
  return { kind: 'slot', slot: key }
}

/**
 * 构造字面量表达式节点。
 * @param value 字面量数值或字符串
 */
function lit(value: number | string): Twin2dExpr {
  return { kind: 'lit', value }
}

/**
 * 将键值对列表转换为槽位取值 Map。
 * @param entries 槽位键与值的元组列表
 */
function vals(entries: readonly (readonly [string, unknown])[]) {
  return new Map<string, unknown>(entries)
}

const EMPTY = vals([]) // 空槽位取值表

/** 验证 slot 表达式的取值与空值规则。 */
describe('slot 档', () => {
  /** 验证数值与非空字符串可直接读取。 */
  it('取到什么算什么：数直取，非空文本算有值的文本', () => {
    const values = vals([
      ['a', 12.5],
      ['c', '运行中'],
    ])
    expect(evalOf(slot('a'), values)).toBe(12.5)
    expect(evalOf(slot('c'), values)).toBe('运行中')
  })

  /** 验证缺失、空值、非有限数及非法类型返回 null。 */
  it('槽键不存在、值为空或非有限时给 null 而不抛', () => {
    const values = vals([
      ['nil', null],
      ['blank', '  '],
      ['nan', Number.NaN],
      ['inf', Number.POSITIVE_INFINITY],
      ['flag', true],
    ])
    expect(evalOf(slot('missing'), values)).toBeNull()
    expect(evalOf(slot('nil'), values)).toBeNull()
    expect(evalOf(slot('blank'), values)).toBeNull()
    expect(evalOf(slot('nan'), values)).toBeNull()
    expect(evalOf(slot('inf'), values)).toBeNull()
    expect(evalOf(slot('flag'), values)).toBeNull()
  })

  /** 验证数字 0 被视作有效取值。 */
  it('显式 0 算有值——0 kWh 与「取不到」不是一回事', () => {
    expect(evalOf(slot('a'), vals([['a', 0]]))).toBe(0)
  })

  /** 验证数字字符串保持文本类型而不参与数值运算。 */
  it('⚠ 数字字符串保持为文本：实时读数上的引号是脏数据，不许强转成数参与运算', () => {
    const values = vals([
      ['v', '60'],
      ['w', 5],
    ])
    expect(evalOf(slot('v'), values)).toBe('60')
    expect(
      evalOf({ kind: 'sum', of: [slot('v'), slot('w')] }, values),
    ).toBeNull()
    expect(
      evalOf({ kind: 'join', of: [slot('v'), slot('w')], sep: '/' }, values),
    ).toBe('60/5')
  })
})

/** 验证 lit 字面量表达式的求值规则。 */
describe('lit 档', () => {
  /** 验证数值与字符串字面量原样返回。 */
  it('数与串原样给出，空串也是作者写死的取值', () => {
    expect(evalOf(lit(3), EMPTY)).toBe(3)
    expect(evalOf(lit('—'), EMPTY)).toBe('—')
    expect(evalOf(lit(''), EMPTY)).toBe('')
  })

  /** 验证非有限数值字面量返回 null。 */
  it('非有限的字面量当无值', () => {
    expect(evalOf(lit(Number.NaN), EMPTY)).toBeNull()
  })
})

/** 验证 first 兜底算子的求值规则。 */
describe('first 档', () => {
  /** 验证返回第一个有值的候选结果。 */
  it('逐个取，第一个有值的赢', () => {
    const expr: Twin2dExpr = {
      kind: 'first',
      of: [slot('a'), slot('b'), lit(-1)],
    }
    expect(evalOf(expr, vals([['b', 5]]))).toBe(5)
  })

  /** 验证显式 0 被视为有效候选值并优先返回。 */
  it('⚠ 显式 0 赢过后面的候选，不许被当成「没取到」跳过去', () => {
    const expr: Twin2dExpr = { kind: 'first', of: [slot('a'), slot('b')] }
    const values = vals([
      ['a', 0],
      ['b', 99],
    ])
    expect(evalOf(expr, values)).toBe(0)
  })

  /** 验证无有效候选或空列表时返回 null。 */
  it('一个候选都没值时给 null；空候选表同样给 null', () => {
    expect(
      evalOf({ kind: 'first', of: [slot('a'), slot('b')] }, EMPTY),
    ).toBeNull()
    expect(evalOf({ kind: 'first', of: [] }, EMPTY)).toBeNull()
  })
})

/** 验证 sum 求和算子的求值规则。 */
describe('sum 档', () => {
  /** 验证所有操作数为数值时返回总和。 */
  it('逐项相加', () => {
    const expr: Twin2dExpr = { kind: 'sum', of: [slot('a'), slot('b'), lit(1)] }
    const values = vals([
      ['a', 2],
      ['b', 3],
    ])
    expect(evalOf(expr, values)).toBe(6)
  })

  /** 验证任一操作数缺失时返回 null。 */
  it('⚠ 缺一项整式为空：少一路的合计会被当成总量读走', () => {
    const expr: Twin2dExpr = { kind: 'sum', of: [slot('a'), slot('b')] }
    expect(evalOf(expr, vals([['a', 2]]))).toBeNull()
  })

  /** 验证包含文本操作数时返回 null。 */
  it('文本项不参与相加，整式同样为空', () => {
    expect(evalOf({ kind: 'sum', of: [lit(1), lit('—')] }, EMPTY)).toBeNull()
  })

  /** 验证空列表或求和溢出时返回 null。 */
  it('空项表给 null，溢出成非有限数也给 null', () => {
    expect(evalOf({ kind: 'sum', of: [] }, EMPTY)).toBeNull()
    expect(
      evalOf({ kind: 'sum', of: [lit(1e308), lit(1e308)] }, EMPTY),
    ).toBeNull()
  })
})

/** 验证 ratio 比值算子的求值规则。 */
describe('ratio 档', () => {
  /** 验证正常分子分母按放大倍数返回比值。 */
  it('按 scale 放大商', () => {
    const expr: Twin2dExpr = {
      kind: 'ratio',
      num: slot('out'),
      den: slot('in'),
      scale: 100,
    }
    const values = vals([
      ['out', 30],
      ['in', 120],
    ])
    expect(evalOf(expr, values)).toBe(25)
  })

  /** 验证分母非正或缺失时返回 null。 */
  it('⚠ 分母 0 或负数一律给 null：给 0% 会让「没在跑」和「效率为零」长得一样', () => {
    const expr: Twin2dExpr = {
      kind: 'ratio',
      num: lit(30),
      den: slot('in'),
      scale: 100,
    }
    expect(evalOf(expr, vals([['in', 0]]))).toBeNull()
    expect(evalOf(expr, vals([['in', -5]]))).toBeNull()
    expect(evalOf(expr, EMPTY)).toBeNull()
  })

  /** 验证分子缺失或倍率非有限时返回 null。 */
  it('分子取不到、或结果溢出时给 null', () => {
    expect(
      evalOf({ kind: 'ratio', num: slot('out'), den: lit(2), scale: 1 }, EMPTY),
    ).toBeNull()
    expect(
      evalOf(
        {
          kind: 'ratio',
          num: lit(1),
          den: lit(2),
          scale: Number.POSITIVE_INFINITY,
        },
        EMPTY,
      ),
    ).toBeNull()
  })
})

/** 验证 scale 缩放算子的求值规则。 */
describe('scale 档', () => {
  /** 验证操作数按常数倍率缩放。 */
  it('乘一个常数', () => {
    expect(
      evalOf({ kind: 'scale', of: slot('cop'), by: 100 }, vals([['cop', 4.2]])),
    ).toBe(420)
  })

  /** 验证操作数缺失或结果溢出时返回 null。 */
  it('操作数取不到、或乘出非有限数时给 null', () => {
    expect(
      evalOf({ kind: 'scale', of: slot('cop'), by: 100 }, EMPTY),
    ).toBeNull()
    expect(
      evalOf(
        { kind: 'scale', of: lit(2), by: Number.POSITIVE_INFINITY },
        EMPTY,
      ),
    ).toBeNull()
  })
})

/** 验证 join 字符串拼接算子的基本规则。 */
describe('join 档', () => {
  /** 验证仅拼接有值项并跳过缺失项。 */
  it('按分隔符拼有值的项，缺的项直接跳过', () => {
    const expr: Twin2dExpr = {
      kind: 'join',
      of: [slot('temperature_c'), slot('level_pct')],
      sep: ' · ',
    }
    expect(
      evalOf(
        expr,
        vals([
          ['temperature_c', 58],
          ['level_pct', 72],
        ]),
      ),
    ).toBe('58 · 72')
    expect(evalOf(expr, vals([['temperature_c', 58]]))).toBe('58')
  })

  /** 验证全部项缺失时返回 null 而非空字符串。 */
  it('⚠ 一项都拼不出时给 null 而不是空串：空白格看起来像样式坏了', () => {
    const expr: Twin2dExpr = { kind: 'join', of: [slot('a')], sep: ' · ' }
    expect(evalOf(expr, EMPTY)).toBeNull()
  })
})

/** 验证 join 算子对直接槽位应用格式配置的行为。 */
describe('join 档逐段过槽位口径', () => {
  const reading: Twin2dExpr = {
    kind: 'join',
    of: [slot('temperature_c'), slot('level_pct')],
    sep: ' · ',
  }
  const formats: Twin2dSlotFormats = new Map([
    ['temperature_c', fmt({ precision: 1, unit: '℃' })],
    ['level_pct', fmt({ precision: 0, unit: '%' })],
  ])

  /** 验证各槽位按自身精度与单位格式化后拼接。 */
  it('单位与精度取自各自的槽位，单位紧贴数值', () => {
    expect(
      evalExpr(
        reading,
        vals([
          ['temperature_c', 100],
          ['level_pct', 0],
        ]),
        formats,
      ),
    ).toBe('100.0℃ · 0%')
  })

  /** 验证缺失段被跳过且保留段维持自身格式。 */
  it('缺的那一段照旧整段跳过，留下的那一段仍带自己的单位', () => {
    expect(evalExpr(reading, vals([['level_pct', 82.6]]), formats)).toBe('83%')
  })

  /** 验证枚举映射命中时输出映射文案且不附加单位。 */
  it('映射表也是口径的一部分：命中时出词条且不拼单位', () => {
    const expr: Twin2dExpr = { kind: 'join', of: [slot('s')], sep: '' }
    const table: Twin2dSlotFormats = new Map([
      ['s', fmt({ unit: 'kW', enumMap: { '1': '运行' } })],
    ])
    expect(evalExpr(expr, vals([['s', 1]]), table)).toBe('运行')
  })

  /** 验证复合中间表达式直接拼接而不应用槽位格式。 */
  it('只有直接写在 join 里的 slot 一档过口径，算出来的中间值直拼', () => {
    const expr: Twin2dExpr = {
      kind: 'join',
      of: [{ kind: 'scale', of: slot('temperature_c'), by: 2 }],
      sep: ' · ',
    }
    expect(evalExpr(expr, vals([['temperature_c', 100]]), formats)).toBe('200')
  })

  /** 验证未配置格式表的槽位直接拼接原始值。 */
  it('口径表里查不到这个键时直拼，不编一份缺省口径', () => {
    const expr: Twin2dExpr = { kind: 'join', of: [slot('stored_kwh')], sep: '' }
    expect(evalExpr(expr, vals([['stored_kwh', 12.5]]), formats)).toBe('12.5')
  })

  /** 验证格式化仅影响拼接结果而不改变算术求值类型。 */
  it('口径只作用在拼接上：同一个槽进四则运算仍是数', () => {
    expect(
      evalExpr(
        { kind: 'sum', of: [slot('temperature_c'), slot('level_pct')] },
        vals([
          ['temperature_c', 100],
          ['level_pct', 0],
        ]),
        formats,
      ),
    ).toBe(100)
  })
})

/** 验证表达式求值与引用收集的深度上限保护。 */
describe('深度上限', () => {
  const deep: Twin2dExpr = {
    kind: 'scale',
    of: {
      kind: 'scale',
      of: { kind: 'scale', of: slot('a'), by: 1 },
      by: 1,
    },
    by: 1,
  }

  /** 验证三层以内表达式正常求值。 */
  it('三层之内照常求值', () => {
    const three: Twin2dExpr = {
      kind: 'scale',
      of: { kind: 'scale', of: slot('a'), by: 2 },
      by: 3,
    }
    expect(evalOf(three, vals([['a', 5]]))).toBe(30)
  })

  /** 验证超出深度限制的分支返回 null。 */
  it('第四层整枝给 null，不递归下去', () => {
    expect(evalOf(deep, vals([['a', 5]]))).toBeNull()
  })

  /** 验证超深分支不会被收集进槽位引用表。 */
  it('超深的枝也不进槽引用表——报成「被引用」会多出一行永远喂不到的槽', () => {
    expect(exprSlotRefs(deep)).toEqual([])
  })
})

/** 验证 exprSlotRefs 的槽位引用收集与去重。 */
describe('exprSlotRefs', () => {
  /** 验证遍历所有算子并按首次出现顺序去重。 */
  it('七档都走到，按首次出现去重', () => {
    const expr: Twin2dExpr = {
      kind: 'first',
      of: [
        slot('a'),
        lit(1),
        { kind: 'scale', of: slot('b'), by: 100 },
        { kind: 'ratio', num: slot('a'), den: slot('c'), scale: 100 },
        { kind: 'sum', of: [slot('d')] },
        { kind: 'join', of: [slot('e')], sep: '·' },
      ],
    }
    expect(exprSlotRefs(expr)).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  /** 验证纯字面量表达式返回空引用列表。 */
  it('不含槽引用的算式给空表', () => {
    expect(exprSlotRefs(lit(1))).toEqual([])
  })
})

/** 验证典型三级兜底表达式的求值与引用提取。 */
describe('参考项目的两条三级兜底链', () => {
  const output: Twin2dExpr = {
    kind: 'first',
    of: [slot('output_kwh'), slot('outputKwh'), slot('today_kwh')],
  }
  const efficiency: Twin2dExpr = {
    kind: 'first',
    of: [
      slot('efficiency_pct'),
      { kind: 'scale', of: slot('cop'), by: 100 },
      {
        kind: 'ratio',
        num: slot('output_kwh'),
        den: slot('input_kwh'),
        scale: 100,
      },
    ],
  }

  /** 验证产出量三级回退表达式按优先级命中。 */
  it('output 三级：三个键各命中一次', () => {
    expect(evalOf(output, vals([['output_kwh', 120]]))).toBe(120)
    expect(evalOf(output, vals([['outputKwh', 121]]))).toBe(121)
    expect(evalOf(output, vals([['today_kwh', 122]]))).toBe(122)
    expect(evalOf(output, EMPTY)).toBeNull()
  })

  /** 验证效率三级回退表达式覆盖直读、缩放与比值分支。 */
  it('efficiency 三级：直读 → cop×100 → 出/入×100', () => {
    expect(evalOf(efficiency, vals([['efficiency_pct', 88]]))).toBe(88)
    expect(evalOf(efficiency, vals([['cop', 4.2]]))).toBeCloseTo(420, 10)
    expect(
      evalOf(
        efficiency,
        vals([
          ['output_kwh', 30],
          ['input_kwh', 120],
        ]),
      ),
    ).toBe(25)
  })

  /** 验证分母为零时效率兜底链返回 null。 */
  it('⚠ 投入量为 0 时整条链落空，而不是显示 0%', () => {
    const values = vals([
      ['output_kwh', 30],
      ['input_kwh', 0],
    ])
    expect(evalOf(efficiency, values)).toBeNull()
  })

  /** 验证两条兜底链提取的引用槽位集合准确。 */
  it('两条链引用到的槽键正是绑点面板要留的那几个', () => {
    expect(exprSlotRefs(output)).toEqual([
      'output_kwh',
      'outputKwh',
      'today_kwh',
    ])
    expect(exprSlotRefs(efficiency)).toEqual([
      'efficiency_pct',
      'cop',
      'output_kwh',
      'input_kwh',
    ])
  })
})

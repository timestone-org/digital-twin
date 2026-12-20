/**
 * @fileoverview 测试派生槽表达式与变体触发条件的归一化及深度限制规则。
 */
import { describe, expect, it } from 'vitest'

import { normalizeCondition, normalizeExpr } from '../src/normalizeExprs'

/** 验证 normalizeExpr 对基础算子的识别与清洗。 */
describe('normalizeExpr 的取档', () => {
  /** 验证非对象与未知算子返回 null。 */
  it('非对象与认不出的算子一律丢弃', () => {
    expect(normalizeExpr(null)).toBeNull()
    expect(normalizeExpr({ kind: 'pow', of: [] })).toBeNull()
  })

  /** 验证空白槽位键返回 null 并对有效键去空白。 */
  it('slot 引用空 key 时丢弃', () => {
    expect(normalizeExpr({ kind: 'slot', slot: ' ' })).toBeNull()
    expect(normalizeExpr({ kind: 'slot', slot: ' cop ' })).toEqual({
      kind: 'slot',
      slot: 'cop',
    })
  })

  /** 验证字面量仅保留有限数与字符串。 */
  it('lit 只收有限数与字符串，非有限数与其它类型丢弃', () => {
    expect(normalizeExpr({ kind: 'lit', value: 0 })).toEqual({
      kind: 'lit',
      value: 0,
    })
    expect(normalizeExpr({ kind: 'lit', value: '—' })).toEqual({
      kind: 'lit',
      value: '—',
    })
    expect(normalizeExpr({ kind: 'lit', value: Number.NaN })).toBeNull()
    expect(normalizeExpr({ kind: 'lit', value: true })).toBeNull()
  })
})

/** 验证 normalizeExpr 对列表型算子的归一化规则。 */
describe('normalizeExpr 的列表算子', () => {
  /** 验证操作数全部无效时返回 null。 */
  it('一个操作数都不剩时整条丢弃', () => {
    expect(normalizeExpr({ kind: 'first', of: [] })).toBeNull()
    expect(normalizeExpr({ kind: 'sum', of: ['x'] })).toBeNull()
  })

  /** 验证逐项过滤无效操作数并保留其余有效项。 */
  it('first 与 sum 逐项收，坏的一项丢弃、其余照旧', () => {
    expect(
      normalizeExpr({
        kind: 'first',
        of: [{ kind: 'slot', slot: 'a' }, 'x', { kind: 'lit', value: 1 }],
      }),
    ).toEqual({
      kind: 'first',
      of: [
        { kind: 'slot', slot: 'a' },
        { kind: 'lit', value: 1 },
      ],
    })
    expect(
      normalizeExpr({ kind: 'sum', of: [{ kind: 'lit', value: 2 }] }),
    ).toEqual({ kind: 'sum', of: [{ kind: 'lit', value: 2 }] })
  })

  /** 验证 join 分隔符保留空白且非字符串回退空串。 */
  it('join 的分隔符原样保留两侧空格，非字符串回空串', () => {
    expect(
      normalizeExpr({
        kind: 'join',
        sep: ' · ',
        of: [{ kind: 'slot', slot: 'a' }],
      }),
    ).toEqual({ kind: 'join', sep: ' · ', of: [{ kind: 'slot', slot: 'a' }] })
    expect(
      normalizeExpr({
        kind: 'join',
        sep: 3,
        of: [{ kind: 'slot', slot: 'a' }],
      }),
    ).toEqual({ kind: 'join', sep: '', of: [{ kind: 'slot', slot: 'a' }] })
  })
})

/** 验证 normalizeExpr 对算术型算子的归一化规则。 */
describe('normalizeExpr 的算术算子', () => {
  /** 验证 scale 缺少操作数时丢弃且缺失倍率回退 1。 */
  it('scale 缺操作数时丢弃，倍率取不到数回 1', () => {
    expect(normalizeExpr({ kind: 'scale', by: 100 })).toBeNull()
    expect(
      normalizeExpr({ kind: 'scale', of: { kind: 'slot', slot: 'cop' } }),
    ).toEqual({ kind: 'scale', of: { kind: 'slot', slot: 'cop' }, by: 1 })
  })

  /** 验证 ratio 缺少分子或分母时返回 null。 */
  it('ratio 缺分子或分母时整条丢弃', () => {
    expect(
      normalizeExpr({ kind: 'ratio', num: { kind: 'slot', slot: 'a' } }),
    ).toBeNull()
    expect(
      normalizeExpr({ kind: 'ratio', den: { kind: 'slot', slot: 'b' } }),
    ).toBeNull()
  })

  /** 验证 ratio 省略倍率时默认为 1。 */
  it('ratio 不给放大倍数时回 1', () => {
    expect(
      normalizeExpr({
        kind: 'ratio',
        num: { kind: 'slot', slot: 'a' },
        den: { kind: 'slot', slot: 'b' },
      }),
    ).toEqual({
      kind: 'ratio',
      num: { kind: 'slot', slot: 'a' },
      den: { kind: 'slot', slot: 'b' },
      scale: 1,
    })
  })

  /** 验证 ratio 倍率支持数字字符串解析。 */
  it('ratio 的放大倍数收数字串', () => {
    expect(
      normalizeExpr({
        kind: 'ratio',
        num: { kind: 'slot', slot: 'a' },
        den: { kind: 'slot', slot: 'b' },
        scale: '100',
      }),
    ).toEqual({
      kind: 'ratio',
      num: { kind: 'slot', slot: 'a' },
      den: { kind: 'slot', slot: 'b' },
      scale: 100,
    })
  })
})

/** 验证 normalizeExpr 的递归深度限制。 */
describe('normalizeExpr 的深度上限', () => {
  /** 验证三层以内表达式被完整保留。 */
  it('三层的兜底链完整留着', () => {
    const chain = {
      kind: 'first',
      of: [
        { kind: 'slot', slot: 'efficiency_pct' },
        { kind: 'scale', of: { kind: 'slot', slot: 'cop' }, by: 100 },
      ],
    }
    expect(normalizeExpr(chain)).toEqual(chain)
  })

  /** 验证超限深层节点被丢弃并联动剔除无效父级。 */
  it('第四层被丢掉，父级因此少一个操作数而不是算出半截结果', () => {
    const tooDeep = {
      kind: 'first',
      of: [
        {
          kind: 'sum',
          of: [{ kind: 'scale', of: { kind: 'slot', slot: 'a' }, by: 2 }],
        },
      ],
    }
    expect(normalizeExpr(tooDeep)).toBeNull()
  })

  /** 验证传入初始深度时正确扣减剩余深度配额。 */
  it('从非零深度进入时余量随之缩短', () => {
    expect(normalizeExpr({ kind: 'slot', slot: 'a' }, 2)).toEqual({
      kind: 'slot',
      slot: 'a',
    })
    expect(normalizeExpr({ kind: 'slot', slot: 'a' }, 3)).toBeNull()
  })
})

/** 验证 normalizeCondition 对匹配类条件的归一化规则。 */
describe('normalizeCondition 的匹配类三档', () => {
  /** 验证非对象与未知条件类型返回 null。 */
  it('非对象与认不出的 kind 一律丢弃', () => {
    expect(normalizeCondition('hover')).toBeNull()
    expect(normalizeCondition({ kind: 'weather' })).toBeNull()
  })

  /** 验证无效 state 条件返回 null。 */
  it('state 认不出那一档时丢弃整条', () => {
    expect(normalizeCondition({ kind: 'state', state: 'pressed' })).toBeNull()
    expect(normalizeCondition({ kind: 'state', state: 'hover' })).toEqual({
      kind: 'state',
      state: 'hover',
    })
  })

  /** 验证 status 条件按标准顺序过滤并去重。 */
  it('status 只留白名单内的档、按四档顺序排、去重', () => {
    expect(
      normalizeCondition({
        kind: 'status',
        in: ['alarm', 'online', 'alarm', 'hidden'],
      }),
    ).toEqual({ kind: 'status', in: ['online', 'alarm'] })
  })

  /** 验证 status 条件无有效值时返回 null。 */
  it('status 一档都没剩时丢弃整条', () => {
    expect(normalizeCondition({ kind: 'status', in: ['hidden'] })).toBeNull()
  })

  /** 验证 tag 条件去空白、截断并拒绝空键或空值集合。 */
  it('tag 的键值只 trim 与截断、不做白名单，空键或空集合丢弃', () => {
    const long = 'x'.repeat(80)
    const condition = normalizeCondition({
      kind: 'tag',
      key: ` ${long} `,
      in: [long, 'waste-heat', 'waste-heat'],
    })
    expect(condition).toEqual({
      kind: 'tag',
      key: 'x'.repeat(64),
      in: ['x'.repeat(64), 'waste-heat'],
    })
    expect(normalizeCondition({ kind: 'tag', key: ' ', in: ['a'] })).toBeNull()
    expect(normalizeCondition({ kind: 'tag', key: 'k', in: [] })).toBeNull()
  })
})

/** 验证 normalizeCondition 对取值类条件的归一化规则。 */
describe('normalizeCondition 的取值类两档', () => {
  /** 验证 slot 条件遇到未知算子或空槽键时丢弃。 */
  it('slot 认不出算子时整条丢弃，不回落到 eq', () => {
    expect(
      normalizeCondition({ kind: 'slot', slot: 'a', op: 'contains' }),
    ).toBeNull()
    expect(normalizeCondition({ kind: 'slot', slot: ' ', op: 'lt' })).toBeNull()
  })

  /** 验证 slot 缺失阈值时归一化为 null。 */
  it('slot 的两个界值取不到数时是 null，不是 0', () => {
    expect(
      normalizeCondition({ kind: 'slot', slot: 'p', op: 'between', value: 1 }),
    ).toEqual({
      kind: 'slot',
      slot: 'p',
      op: 'between',
      value: 1,
      value2: null,
    })
  })

  /** 验证 has 条件拒绝空槽位集合且默认采用 any 模式。 */
  it('has 的槽位集合为空时丢弃，判定模式缺省 any', () => {
    expect(normalizeCondition({ kind: 'has', slots: [' '] })).toBeNull()
    expect(normalizeCondition({ kind: 'has', slots: ['a', 'a', 'b'] })).toEqual(
      { kind: 'has', slots: ['a', 'b'], mode: 'any' },
    )
    expect(
      normalizeCondition({ kind: 'has', slots: ['a'], mode: 'all' }),
    ).toEqual({ kind: 'has', slots: ['a'], mode: 'all' })
  })
})

/** 验证 normalizeCondition 对 not 嵌套条件的归一化规则。 */
describe('normalizeCondition 的 not 嵌套', () => {
  /** 验证内层条件非法时外层取反一并丢弃。 */
  it('取反里套的条件不合法时整条丢弃', () => {
    expect(normalizeCondition({ kind: 'not', of: { kind: 'x' } })).toBeNull()
    expect(
      normalizeCondition({
        kind: 'not',
        of: { kind: 'state', state: 'alarm' },
      }),
    ).toEqual({ kind: 'not', of: { kind: 'state', state: 'alarm' } })
  })

  /** 验证超过最大嵌套层数的取反条件返回 null。 */
  it('嵌套过深的取反整条丢弃', () => {
    /**
     * 构造指定层数的取反嵌套条件。
     * @param depth 嵌套层数
     */
    const wrap = (depth: number): unknown =>
      depth === 0
        ? { kind: 'state', state: 'hover' }
        : { kind: 'not', of: wrap(depth - 1) }
    expect(normalizeCondition(wrap(4))).not.toBeNull()
    expect(normalizeCondition(wrap(5))).toBeNull()
  })
})

/** 验证 normalizeCondition 对节点字段条件的归一化规则。 */
describe('normalizeCondition 的 field 一档', () => {
  /** 验证非白名单字段名的条件被丢弃。 */
  it('字段名不在三档白名单里整条丢弃', () => {
    expect(
      normalizeCondition({ kind: 'field', field: 'x', in: ['a'] }),
    ).toBeNull()
    expect(
      normalizeCondition({ kind: 'field', field: 'labelPos', in: ['top'] }),
    ).toEqual({ kind: 'field', field: 'labelPos', test: 'in', in: ['top'] })
  })

  /** 验证默认判据按 in 处理且拒绝空名单。 */
  it('判据缺席按 in 走，空名单整条丢弃', () => {
    expect(
      normalizeCondition({ kind: 'field', field: 'badgeShape', in: [] }),
    ).toBeNull()
    expect(
      normalizeCondition({ kind: 'field', field: 'badgeShape', in: ['  '] }),
    ).toBeNull()
  })

  /** 验证 present 判据允许空值名单。 */
  it('present 一档不看名单，空名单照样成立', () => {
    expect(
      normalizeCondition({ kind: 'field', field: 'badge', test: 'present' }),
    ).toEqual({ kind: 'field', field: 'badge', test: 'present', in: [] })
  })

  /** 验证未知判据回退为 in 并按空名单规则校验。 */
  it('判据认不出时退回 in，于是空名单照旧整条丢弃', () => {
    expect(
      normalizeCondition({ kind: 'field', field: 'badge', test: 'maybe' }),
    ).toBeNull()
    expect(
      normalizeCondition({
        kind: 'field',
        field: 'badge',
        test: 'maybe',
        in: ['A', 'A', 'B'],
      }),
    ).toEqual({ kind: 'field', field: 'badge', test: 'in', in: ['A', 'B'] })
  })
})

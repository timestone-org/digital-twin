/**
 * @fileoverview 校验 `@dt/twin2d` 与 `shared/thresholds` 的阈值算子集合及判定结果保持一致。
 */
import { describe, expect, it } from 'vitest'
import {
  THRESHOLD_OPS,
  evaluateThresholds,
  normalizeRules,
} from '../../../packages/modules/src/shared/thresholds'
import { TWIN_2D_THRESHOLD_OPS } from '../../../packages/twin2d/src/kinds'
import { normalizeCondition } from '../../../packages/twin2d/src/normalizeExprs'
import { evalCondition } from '../../../packages/twin2d/src/variants'
import type { Twin2dVariantCtx } from '../../../packages/twin2d/src/variants'

// 预期的八档阈值算子列表与顺序
const EXPECTED_OPS = [
  'lt',
  'lte',
  'gt',
  'gte',
  'between',
  'outside',
  'eq',
  'neq',
]

/** 单条阈值判定一致性用例。 */
interface ParityRow {
  readonly why: string
  readonly op: string
  readonly value: number | null
  readonly value2: number | null
  readonly reading: unknown
  readonly hit: boolean
}

const READING = 50 // 基准被测读数

// 覆盖八档算子与边界值的判定用例表
const TABLE: readonly ParityRow[] = [
  {
    why: 'lt 严格小于',
    op: 'lt',
    value: 60,
    value2: null,
    reading: READING,
    hit: true,
  },
  {
    why: 'lt 不含端点',
    op: 'lt',
    value: 50,
    value2: null,
    reading: READING,
    hit: false,
  },
  {
    why: 'lte 含端点',
    op: 'lte',
    value: 50,
    value2: null,
    reading: READING,
    hit: true,
  },
  {
    why: 'lte 越界',
    op: 'lte',
    value: 49,
    value2: null,
    reading: READING,
    hit: false,
  },
  {
    why: 'gt 严格大于',
    op: 'gt',
    value: 40,
    value2: null,
    reading: READING,
    hit: true,
  },
  {
    why: 'gt 不含端点',
    op: 'gt',
    value: 50,
    value2: null,
    reading: READING,
    hit: false,
  },
  {
    why: 'gte 含端点',
    op: 'gte',
    value: 50,
    value2: null,
    reading: READING,
    hit: true,
  },
  {
    why: 'gte 越界',
    op: 'gte',
    value: 51,
    value2: null,
    reading: READING,
    hit: false,
  },
  {
    why: 'eq 相等',
    op: 'eq',
    value: 50,
    value2: null,
    reading: READING,
    hit: true,
  },
  {
    why: 'eq 不等',
    op: 'eq',
    value: 49,
    value2: null,
    reading: READING,
    hit: false,
  },
  {
    why: 'neq 不等',
    op: 'neq',
    value: 49,
    value2: null,
    reading: READING,
    hit: true,
  },
  {
    why: 'neq 相等',
    op: 'neq',
    value: 50,
    value2: null,
    reading: READING,
    hit: false,
  },
  {
    why: 'between 含下端点',
    op: 'between',
    value: 50,
    value2: 60,
    reading: READING,
    hit: true,
  },
  {
    why: 'between 含上端点',
    op: 'between',
    value: 40,
    value2: 50,
    reading: READING,
    hit: true,
  },
  {
    why: 'between 区间外',
    op: 'between',
    value: 51,
    value2: 60,
    reading: READING,
    hit: false,
  },
  {
    why: 'between 上下界写反照旧成立',
    op: 'between',
    value: 60,
    value2: 40,
    reading: READING,
    hit: true,
  },
  {
    why: 'between 缺上界判不中',
    op: 'between',
    value: 40,
    value2: null,
    reading: READING,
    hit: false,
  },
  {
    why: 'outside 在区间之外',
    op: 'outside',
    value: 51,
    value2: 60,
    reading: READING,
    hit: true,
  },
  {
    why: 'outside 在区间之内',
    op: 'outside',
    value: 40,
    value2: 60,
    reading: READING,
    hit: false,
  },
  {
    why: 'outside 端点上算区间内',
    op: 'outside',
    value: 50,
    value2: 60,
    reading: READING,
    hit: false,
  },
  {
    why: 'outside 上下界写反照旧不成立',
    op: 'outside',
    value: 60,
    value2: 40,
    reading: READING,
    hit: false,
  },
  {
    why: 'outside 缺上界判不中',
    op: 'outside',
    value: 40,
    value2: null,
    reading: READING,
    hit: false,
  },
  {
    why: '阈值缺省判不中',
    op: 'gt',
    value: null,
    value2: null,
    reading: READING,
    hit: false,
  },
  {
    why: '读数缺省判不中',
    op: 'gt',
    value: 40,
    value2: null,
    reading: null,
    hit: false,
  },
  {
    why: '读数非有限数判不中',
    op: 'gt',
    value: 40,
    value2: null,
    reading: Number.NaN,
    hit: false,
  },
  {
    why: '读数是非数文本判不中',
    op: 'gt',
    value: 40,
    value2: null,
    reading: 'n/a',
    hit: false,
  },
  {
    why: '⚠ 读数是数字字符串时两边一样判不中',
    op: 'gt',
    value: 40,
    value2: null,
    reading: '60',
    hit: false,
  },
  {
    why: '⚠ 带空白的数字字符串同样两边都判不中',
    op: 'gt',
    value: 40,
    value2: null,
    reading: ' 60 ',
    hit: false,
  },
]

/**
 * 使用 2D 孪生条件求值逻辑计算用例是否命中。
 * @param row 待测一致性用例
 */
function twin2dHit(row: ParityRow): boolean {
  const cond = normalizeCondition({
    kind: 'slot',
    slot: 'v',
    op: row.op,
    value: row.value,
    value2: row.value2,
  })
  if (cond === null) return false
  const ctx: Twin2dVariantCtx = {
    states: new Set(),
    status: null,
    tags: new Map(),
    slots: new Map([['v', row.reading]]),
    fields: new Map(),
  }
  return evalCondition(cond, ctx)
}

/**
 * 使用共享阈值规则求值逻辑计算用例是否命中。
 * @param row 待测一致性用例
 */
function thresholdHit(row: ParityRow): boolean {
  const rules = normalizeRules([
    {
      op: row.op,
      value: row.value,
      value2: row.value2,
      level: 'warning',
    },
  ])
  return evaluateThresholds(row.reading, rules) !== null
}

/** 校验两处阈值算子定义在名称与顺序上一致。 */
describe('两份算子表逐字相同', () => {
  /** 校验 2D 孪生与共享模块的算子列表完全一致。 */
  it('名字与顺序一模一样——名字对不上时编辑器下拉里的档位落不进另一侧', () => {
    expect([...TWIN_2D_THRESHOLD_OPS]).toEqual([...THRESHOLD_OPS])
  })

  /** 校验算子列表与预期的八档算子一致。 */
  it('八档一个不多一个不少', () => {
    expect([...TWIN_2D_THRESHOLD_OPS]).toEqual(EXPECTED_OPS)
  })
})

/** 校验两处阈值求值逻辑对同一输入表的判定一致。 */
describe('同一张输入表两边判定一致', () => {
  /** 确认用例表覆盖了全部八档算子。 */
  it('这张表把八档算子都过了一遍，漏一档等于那一档没被比过', () => {
    const covered = new Set(TABLE.map((row) => row.op))
    expect([...covered].sort()).toEqual([...THRESHOLD_OPS].sort())
  })

  for (const row of TABLE) {
    /** 校验当前输入在两处阈值求值中均返回预期布尔结果。 */
    it(`${row.why}：2D 图与阈值卡片都判 ${row.hit}`, () => {
      expect([twin2dHit(row), thresholdHit(row)]).toEqual([row.hit, row.hit])
    })
  }
})

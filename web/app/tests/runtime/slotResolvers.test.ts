/** @fileoverview 常量槽与派生计算槽同步求值及状态透传的单元测试。 */
import { COMPUTE_OPS, type ComputeOp } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import { isDataSourceError } from '@/runtime/dataSourceError'
import {
  computeValue,
  resolveComputedSlot,
  resolveStaticValue,
} from '@/runtime/slotResolvers'

const VALUES = { a: 8, b: 2, c: 4 } // 测试用默认输入值映射

/**
 * 调用 computeValue 计算指定运算符的结果。
 * @param op 计算运算符
 * @param inputs 输入槽名称列表
 * @param values 输入值映射表
 */
function compute(
  op: ComputeOp,
  inputs: string[],
  values: Record<string, unknown> = VALUES,
): number | null {
  return computeValue({ op, inputs }, values)
}

/** 验证常量取值函数对有效值、假值与缺失值的处理。 */
describe('常量取值', () => {
  /** 验证非空配置值原样包裹在 ok 槽中。 */
  it('落值一律原样带出', () => {
    expect(resolveStaticValue('运行中')).toEqual({
      state: 'ok',
      value: '运行中',
    })
  })

  /** 验证 0、false 与空字符串均视为合法常量。 */
  it('0 与 false 与空串都是合法常量', () => {
    expect(resolveStaticValue(0)).toEqual({ state: 'ok', value: 0 })
    expect(resolveStaticValue(false)).toEqual({ state: 'ok', value: false })
    expect(resolveStaticValue('')).toEqual({ state: 'ok', value: '' })
  })

  /** 验证 undefined 返回 missing-static-value 错误槽。 */
  it('没配过值时给 error 槽而不是 undefined', () => {
    const slot = resolveStaticValue(undefined)

    expect(slot.state).toBe('error')
    expect(slot).toMatchObject({ error: { code: 'missing-static-value' } })
    if (slot.state === 'error') {
      expect(isDataSourceError(slot.error)).toBe(true)
    }
  })

  /** 验证 null 返回 missing-static-value 错误槽。 */
  it('落库的 null 同样算没配过', () => {
    const slot = resolveStaticValue(null)

    expect(slot).toMatchObject({
      state: 'error',
      error: { code: 'missing-static-value' },
    })
  })
})

/** 验证各计算运算符的基础运算语义。 */
describe('七种运算符', () => {
  /** 验证契约声明的全部运算符均可对有效输入求出结果。 */
  it('契约里的每个运算符都算得出值', () => {
    for (const op of COMPUTE_OPS) {
      expect(compute(op, ['a', 'b'])).not.toBeNull()
    }
  })

  /** 验证各聚合与差值运算符按定义输出预期结果。 */
  it.each([
    { op: 'sum' as const, expected: 14 },
    { op: 'avg' as const, expected: 14 / 3 },
    { op: 'min' as const, expected: 2 },
    { op: 'max' as const, expected: 8 },
    { op: 'product' as const, expected: 64 },
    { op: 'diff' as const, expected: 2 },
  ])('$op 按定义算出结果', ({ op, expected }) => {
    expect(compute(op, ['a', 'b', 'c'])).toBe(expected)
  })

  /** 验证 diff 按首项减去其余项计算。 */
  it('diff 是首项减去其余之和', () => {
    expect(compute('diff', ['a', 'b'])).toBe(6)
    expect(compute('diff', ['b', 'a'])).toBe(-6)
  })

  /** 验证 ratio 按首项除以后一项计算。 */
  it('ratio 是前一项除以后一项', () => {
    expect(compute('ratio', ['a', 'c'])).toBe(2)
  })

  /** 验证单输入 diff 返回输入本身。 */
  it('单个输入的 diff 就是它自己', () => {
    expect(compute('diff', ['a'])).toBe(8)
  })
})

/** 验证异常输入与边界情况下返回 null 而非部分聚合。 */
describe('诚实的 null', () => {
  /** 验证缺失输入槽时返回 null。 */
  it('输入的槽还没有值时整体算不出来', () => {
    expect(compute('sum', ['a', '不存在的槽'])).toBeNull()
  })

  /** 验证字符串输入不做隐式转换并返回 null。 */
  it('输入是字符串时算不出来，不做 Number 转换', () => {
    expect(compute('sum', ['a', 'b'], { a: 8, b: '2.50' })).toBeNull()
  })

  /** 验证非有限数值输入返回 null。 */
  it('输入是 NaN 或无穷大时算不出来', () => {
    expect(compute('avg', ['a', 'b'], { a: 8, b: Number.NaN })).toBeNull()
    expect(
      compute('avg', ['a', 'b'], { a: 8, b: Number.POSITIVE_INFINITY }),
    ).toBeNull()
  })

  /** 验证 null 与布尔输入返回 null。 */
  it('输入是 null 或布尔时算不出来', () => {
    expect(compute('sum', ['a', 'b'], { a: 8, b: null })).toBeNull()
    expect(compute('sum', ['a', 'b'], { a: 8, b: true })).toBeNull()
  })

  /** 验证空输入列表返回 null。 */
  it('一个输入都没有时给 null 而不是 0', () => {
    expect(compute('sum', [])).toBeNull()
    expect(compute('avg', [])).toBeNull()
    expect(compute('product', [])).toBeNull()
  })

  /** 验证仅部分输入可用时返回 null。 */
  it('部分输入可用也不做部分聚合', () => {
    expect(compute('sum', ['a', 'b', '不存在的槽'])).toBeNull()
  })

  /** 验证除零场景返回 null。 */
  it('ratio 除以零给 null 而不是无穷大', () => {
    expect(compute('ratio', ['a', 'z'], { a: 8, z: 0 })).toBeNull()
  })

  /** 验证 ratio 输入数量不为 2 时返回 null。 */
  it('ratio 的输入不是两个时算不出来', () => {
    expect(compute('ratio', ['a'])).toBeNull()
    expect(compute('ratio', ['a', 'b', 'c'])).toBeNull()
  })

  /** 验证运算结果溢出时返回 null。 */
  it('结果溢出成无穷大时给 null', () => {
    expect(compute('product', ['a', 'b'], { a: 1e308, b: 1e308 })).toBeNull()
  })
})

/** 验证小数位舍入与非法精度回退行为。 */
describe('小数位', () => {
  /** 验证指定合法 precision 时按小数位舍入。 */
  it('按 precision 四舍五入', () => {
    expect(
      computeValue({ op: 'avg', inputs: ['a', 'b'], precision: 2 }, VALUES),
    ).toBe(5)
    expect(
      computeValue({ op: 'ratio', inputs: ['b', 'c'], precision: 3 }, VALUES),
    ).toBe(0.5)
    expect(
      computeValue(
        { op: 'avg', inputs: ['a', 'b', 'c'], precision: 2 },
        VALUES,
      ),
    ).toBe(4.67)
    expect(
      computeValue(
        { op: 'avg', inputs: ['a', 'b', 'c'], precision: 0 },
        VALUES,
      ),
    ).toBe(5)
  })

  /** 验证未提供 precision 时保留原始结果。 */
  it('没给 precision 时不动结果', () => {
    expect(computeValue({ op: 'avg', inputs: ['a', 'b', 'c'] }, VALUES)).toBe(
      14 / 3,
    )
    expect(
      computeValue(
        { op: 'avg', inputs: ['a', 'b', 'c'], precision: null },
        VALUES,
      ),
    ).toBe(14 / 3)
  })

  /** 验证非法 precision 值按未指定处理。 */
  it('precision 不是 0 到 20 的整数时按没给处理', () => {
    const inputs = ['a', 'b', 'c']
    expect(computeValue({ op: 'avg', inputs, precision: 1.5 }, VALUES)).toBe(
      14 / 3,
    )
    expect(computeValue({ op: 'avg', inputs, precision: -1 }, VALUES)).toBe(
      14 / 3,
    )
    expect(computeValue({ op: 'avg', inputs, precision: 21 }, VALUES)).toBe(
      14 / 3,
    )
  })
})

/** 验证派生槽对上游输入状态的传播优先级与结果。 */
describe('上游槽状态透传', () => {
  /** 验证任一上游输入出错时透传错误原因。 */
  it('任一输入槽处于 error 时向上传播错误原因，不伪装成 ok', () => {
    expect(
      resolveComputedSlot(
        { op: 'sum', inputs: ['a', 'b'] },
        { b: 2 },
        {
          a: { state: 'error', message: '实时连接已断开' },
          b: { state: 'ok' },
        },
      ),
    ).toEqual({ state: 'error', message: '实时连接已断开' })
  })

  /** 验证上游错误消息为空白或缺失时使用默认错误文案。 */
  it('上游 error 缺少原因文本时给出默认失败说明', () => {
    expect(
      resolveComputedSlot(
        { op: 'sum', inputs: ['a'] },
        {},
        { a: { state: 'error', message: '   ' } },
      ),
    ).toEqual({ state: 'error', message: '派生输入槽取数失败' })
    expect(
      resolveComputedSlot(
        { op: 'sum', inputs: ['a'] },
        {},
        { a: { state: 'error' } },
      ),
    ).toEqual({ state: 'error', message: '派生输入槽取数失败' })
  })

  /** 验证无 error 且存在 pending 输入时返回 pending。 */
  it('任一输入槽处于 pending 且无 error 时向上传播 pending', () => {
    expect(
      resolveComputedSlot(
        { op: 'sum', inputs: ['a', 'b'] },
        { b: 2 },
        { a: { state: 'pending' }, b: { state: 'ok' } },
      ),
    ).toEqual({ state: 'pending' })
  })

  /** 验证同时存在 pending 与 error 输入时优先返回 error。 */
  it('同时存在 pending 与 error 输入时，error 优先于 pending', () => {
    expect(
      resolveComputedSlot(
        { op: 'sum', inputs: ['a', 'b'] },
        {},
        {
          a: { state: 'pending' },
          b: { state: 'error', message: '点位读数质量不可用' },
        },
      ),
    ).toEqual({ state: 'error', message: '点位读数质量不可用' })
  })

  /** 验证存在陈旧输入时结果透传 isStale 标记。 */
  it('全部输入 ok 且存在陈旧输入时，结果带 isStale 标记', () => {
    expect(
      resolveComputedSlot(
        { op: 'sum', inputs: ['a', 'b'] },
        { a: 2, b: 3 },
        { a: { state: 'ok', isStale: true }, b: { state: 'ok' } },
      ),
    ).toEqual({ state: 'ok', value: 5, isStale: true })
  })

  /** 验证不可算运算、畸形规格及未绑定输入返回 null 值。 */
  it('全部输入 ok 但运算本身不可算（如除零）或旧畸形规格时仍返回诚实 null', () => {
    expect(
      resolveComputedSlot(
        { op: 'ratio', inputs: ['a', 'b'] },
        { a: 2, b: 0 },
        { a: { state: 'ok' }, b: { state: 'ok' } },
      ),
    ).toEqual({ state: 'ok', value: null })
    expect(
      resolveComputedSlot(
        {
          op: 'sum',
          inputs: [],
          invalidWire: { op: 'sum', inputs: ['a', 17] },
        },
        { a: 2 },
        { a: { state: 'ok' } },
      ),
    ).toEqual({ state: 'ok', value: null })
    expect(
      computeValue(
        {
          op: 'sum',
          inputs: [],
          invalidWire: { op: 'sum', inputs: ['a', 17] },
        },
        { a: 2 },
      ),
    ).toBeNull()
    expect(
      resolveComputedSlot(
        { op: 'sum', inputs: ['a', 'unbound'] },
        { a: 2 },
        { a: { state: 'ok' } },
      ),
    ).toEqual({ state: 'ok', value: null })
    expect(
      resolveComputedSlot({ op: 'sum', inputs: ['a', 'b'] }, { a: 2, b: 3 }),
    ).toEqual({ state: 'ok', value: 5 })
  })
})

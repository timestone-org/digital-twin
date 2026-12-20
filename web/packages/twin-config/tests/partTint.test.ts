/** @fileoverview 部件外观与状态染色的归一化、取色规则、缝合与图例文本测试。 */
import { describe, expect, it } from 'vitest'

import { normalizeTwinConfig } from '../src/normalize'
import {
  DEFAULT_PART_LOOK,
  DEFAULT_TINT_GRADIENT,
  normalizePartLook,
  normalizePartTint,
} from '../src/normalizeParts'
import {
  partAppearance,
  partTintColor,
  tintStopText,
  tintedParts,
} from '../src/partTint'
import { stitchPartValues } from '../src/twinMath'
import type { TwinPart, TwinPartTint } from '../src/types'

/**
 * 构造并归一化测试用部件配置。
 *
 * @param over 需要覆盖的部件原始属性。
 */
function part(over: Record<string, unknown> = {}): TwinPart {
  const built = normalizeTwinConfig({ parts: [{ id: 'p1', ...over }] }).parts[0]
  if (built === undefined) throw new Error('造不出部件')
  return built
}

/**
 * 构造并归一化测试用部件染色规则。
 *
 * @param over 需要覆盖的染色规则原始属性。
 */
function tint(over: Record<string, unknown> = {}): TwinPartTint {
  const built = normalizePartTint(over)
  if (built === null) throw new Error('造不出染色规则')
  return built
}

// 运行状态染色档位示例
const RUN_STOP = {
  id: 's1',
  match: 'equals',
  equals: '1',
  color: '#00ff00',
  label: '运行',
}
// 停止状态染色档位示例
const STOP_STOP = { id: 's0', match: 'equals', equals: '0', color: '#ff0000' }

/** 常态外观配置归一化测试。 */
describe('常态外观的归一化', () => {
  /** 验证缺失外观配置时返回默认值。 */
  it('没配过时完全按模型自带的材质走', () => {
    expect(normalizePartLook(undefined)).toEqual(DEFAULT_PART_LOOK)
  })

  /** 验证数值外观属性被夹取至合法区间。 */
  it('不透明度、浓度与自发光各自夹进区间', () => {
    expect(normalizePartLook({ opacity: 5, blend: -1, glow: 99 })).toEqual({
      opacity: 1,
      color: '',
      blend: 0,
      glow: 3,
    })
  })

  /** 验证颜色仅接受 hex 与主题变量 token 格式。 */
  it('颜色只认 hex 与 token，其余一律当没配', () => {
    expect(normalizePartLook({ color: 'var(--State-Danger)' }).color).toBe(
      '--state-danger',
    )
    expect(normalizePartLook({ color: '#ABC' }).color).toBe('#aabbcc')
    expect(normalizePartLook({ color: 'red' }).color).toBe('')
  })
})

/** 状态染色规则归一化测试。 */
describe('染色规则的归一化', () => {
  /** 验证非对象输入返回空染色规则。 */
  it('不是对象即这个部件不取数', () => {
    expect(normalizePartTint(undefined)).toBeNull()
    expect(normalizePartTint('stops')).toBeNull()
    expect(normalizePartTint({})).not.toBeNull()
  })

  /** 验证未知取色模式与匹配方式回落到默认值。 */
  it('取色方式与命中方式认不出来时各回落到缺省', () => {
    const rule = tint({ mode: 'rainbow', stops: [{ id: 's1', match: '???' }] })

    expect(rule.mode).toBe('stops')
    expect(rule.stops[0]?.match).toBe('range')
  })

  /** 验证缺失或非法渐变字段回落到默认值。 */
  it('渐变缺了哪一项就补哪一项，非法色也退回缺省色', () => {
    expect(tint({ gradient: { min: 20, to: 'nope' } }).gradient).toEqual({
      min: 20,
      max: DEFAULT_TINT_GRADIENT.max,
      from: DEFAULT_TINT_GRADIENT.from,
      to: DEFAULT_TINT_GRADIENT.to,
    })
  })

  /** 验证无颜色档位在归一化后被保留。 */
  it('颜色空着的档位照样保留', () => {
    expect(tint({ stops: [{ id: 's1', match: 'range' }] }).stops).toHaveLength(
      1,
    )
  })

  /** 验证非对象档位被过滤且有效档位保序。 */
  it('非对象的档位条目丢掉，档位顺序原样不重排', () => {
    const rule = tint({ stops: [null, RUN_STOP, STOP_STOP] })

    expect(rule.stops.map((stop) => stop.id)).toEqual(['s1', 's0'])
  })

  /** 验证配置归一化具备幂等性。 */
  it('归一化跑两遍与跑一遍结果相同', () => {
    const once = normalizeTwinConfig({
      parts: [
        { id: 'p1', look: { opacity: 0.4 }, tint: { stops: [RUN_STOP] } },
      ],
    })

    expect(normalizeTwinConfig(once)).toEqual(once)
  })
})

/** 等值档位取色逻辑测试。 */
describe('按档取色', () => {
  const RULE = tint({ stops: [STOP_STOP, RUN_STOP], fallback: '#0000ff' })

  /** 验证按顺序返回首个命中档位颜色。 */
  it('自上而下取第一个命中的档', () => {
    expect(partTintColor(RULE, 1)).toEqual({ kind: 'solid', spec: '#00ff00' })
    expect(partTintColor(RULE, 0)).toEqual({ kind: 'solid', spec: '#ff0000' })
  })

  /** 验证等值比较支持数字与大小写无关字符串。 */
  it('两边都能当数时按数比，比不了数时不分大小写按字符串比', () => {
    expect(partTintColor(RULE, '1')).toEqual({ kind: 'solid', spec: '#00ff00' })
    expect(
      partTintColor(tint({ stops: [{ ...RUN_STOP, equals: 'RUN' }] }), 'run'),
    ).toEqual({ kind: 'solid', spec: '#00ff00' })
  })

  /** 验证布尔读数与数值及布尔字面量匹配。 */
  it('布尔读数按 1 / 0 比，也认档位里填的 true / false', () => {
    expect(partTintColor(RULE, true)).toEqual({
      kind: 'solid',
      spec: '#00ff00',
    })
    expect(partTintColor(RULE, false)).toEqual({
      kind: 'solid',
      spec: '#ff0000',
    })
    expect(
      partTintColor(tint({ stops: [{ ...RUN_STOP, equals: 'TRUE' }] }), true),
    ).toEqual({ kind: 'solid', spec: '#00ff00' })
    expect(
      partTintColor(tint({ stops: [RUN_STOP], fallback: '#0000ff' }), false),
    ).toEqual({ kind: 'solid', spec: '#0000ff' })
  })

  /** 验证未命中档位时使用回落色。 */
  it('一档都没命中时走回落色', () => {
    expect(partTintColor(RULE, 7)).toEqual({ kind: 'solid', spec: '#0000ff' })
  })

  /** 验证缺失或非有限读数回落到回落色。 */
  it('取不到数时也走回落色，不是保持上一次的颜色', () => {
    expect(partTintColor(RULE, undefined)).toEqual({
      kind: 'solid',
      spec: '#0000ff',
    })
    expect(partTintColor(RULE, null)).toEqual({
      kind: 'solid',
      spec: '#0000ff',
    })
    expect(partTintColor(RULE, Number.NaN)).toEqual({
      kind: 'solid',
      spec: '#0000ff',
    })
  })

  /** 验证无回落色时返回不染色结果。 */
  it('回落色空着时退回不染色', () => {
    expect(partTintColor(tint({ stops: [] }), 1)).toEqual({ kind: 'none' })
  })

  /** 验证命中空色档位时停止匹配并返回不染色。 */
  it('命中一档颜色空着的，也是不染色——但不再往下比', () => {
    const rule = tint({
      stops: [{ id: 'quiet', match: 'equals', equals: '1' }, RUN_STOP],
      fallback: '#0000ff',
    })

    expect(partTintColor(rule, 1)).toEqual({ kind: 'none' })
  })
})

/** 区间档位匹配测试。 */
describe('区间档', () => {
  const RULE = tint({
    stops: [
      { id: 'lo', match: 'range', to: 60, color: '#00ff00' },
      { id: 'mid', match: 'range', from: 60, to: 80, color: '#ffff00' },
      { id: 'hi', match: 'range', from: 80, color: '#ff0000' },
    ],
  })

  /** 验证区间档位采用左闭右开边界。 */
  it('下界含、上界不含', () => {
    expect(partTintColor(RULE, 59.9)).toEqual({
      kind: 'solid',
      spec: '#00ff00',
    })
    expect(partTintColor(RULE, 60)).toEqual({ kind: 'solid', spec: '#ffff00' })
    expect(partTintColor(RULE, 80)).toEqual({ kind: 'solid', spec: '#ff0000' })
  })

  /** 验证无上下界区间匹配任意有限数值。 */
  it('两端都空即任意数值都命中', () => {
    const any = tint({
      stops: [{ id: 'any', match: 'range', color: '#111111' }],
    })

    expect(partTintColor(any, -999)).toEqual({ kind: 'solid', spec: '#111111' })
  })

  /** 验证布尔读数按数值参与区间匹配。 */
  it('布尔读数在区间档里按 1 / 0 算', () => {
    expect(partTintColor(RULE, true)).toEqual({
      kind: 'solid',
      spec: '#00ff00',
    })
  })

  /** 验证非数值输入不命中区间档位。 */
  it('值不是数时区间档一律不命中', () => {
    expect(partTintColor(RULE, '停机')).toEqual({ kind: 'none' })
  })
})

/** 区间渐变取色逻辑测试。 */
describe('区间渐变', () => {
  const RULE = tint({
    mode: 'gradient',
    gradient: { min: 0, max: 100, from: '#000000', to: '#ffffff' },
  })

  /** 验证渐变模式返回端点色与插值系数。 */
  it('给的是两端加插值位置，不是算好的颜色', () => {
    expect(partTintColor(RULE, 25)).toEqual({
      kind: 'mix',
      from: '#000000',
      to: '#ffffff',
      t: 0.25,
    })
  })

  /** 验证超界数值的插值系数夹取至端点。 */
  it('超出区间时夹到最近的一端', () => {
    expect(partTintColor(RULE, -50)).toMatchObject({ t: 0 })
    expect(partTintColor(RULE, 500)).toMatchObject({ t: 1 })
  })

  /** 验证零跨度渐变插值系数固定为零。 */
  it('上下端相等时恒取下端', () => {
    const flat = tint({ mode: 'gradient', gradient: { min: 5, max: 5 } })

    expect(partTintColor(flat, 5)).toMatchObject({ t: 0 })
  })

  /** 验证布尔读数按零一区间映射渐变系数。 */
  it('布尔读数按 1 / 0 落在渐变上', () => {
    const unit = tint({ mode: 'gradient', gradient: { min: 0, max: 1 } })

    expect(partTintColor(unit, true)).toMatchObject({ t: 1 })
    expect(partTintColor(unit, false)).toMatchObject({ t: 0 })
  })

  /** 验证非数值输入使用回落色。 */
  it('值不是数时走回落色', () => {
    const withFallback = tint({ mode: 'gradient', fallback: '#0000ff' })

    expect(partTintColor(withFallback, '坏了')).toEqual({
      kind: 'solid',
      spec: '#0000ff',
    })
  })
})

/** 部件综合外观计算测试。 */
describe('一个部件这一刻的完整外观', () => {
  /** 验证无染色规则时保留常态外观属性。 */
  it('没配染色时用常态色，浓度与自发光照配置走', () => {
    const built = part({ look: { color: '#123456', blend: 0.5, glow: 2 } })

    expect(partAppearance(built, 1)).toEqual({
      opacity: 1,
      color: { kind: 'solid', spec: '#123456' },
      blend: 0.5,
      glow: 2,
    })
  })

  /** 验证命中的状态染色覆盖常态颜色。 */
  it('状态染色命中时盖过常态色', () => {
    const built = part({
      look: { color: '#123456' },
      tint: { stops: [RUN_STOP] },
    })

    expect(partAppearance(built, 1).color).toEqual({
      kind: 'solid',
      spec: '#00ff00',
    })
  })

  /** 验证未命中染色且无回落色时退回常态色。 */
  it('染色没命中且回落色空着时，退回常态色', () => {
    const built = part({
      look: { color: '#123456' },
      tint: { stops: [RUN_STOP] },
    })

    expect(partAppearance(built, 0).color).toEqual({
      kind: 'solid',
      spec: '#123456',
    })
  })

  /** 验证常态与染色均为空时返回不染色。 */
  it('常态色也空着就是完全不染色', () => {
    expect(partAppearance(part(), 1).color).toEqual({ kind: 'none' })
  })
})

/** 部件染色读值缝合测试。 */
describe('部件读数的缝合', () => {
  const MIXED = normalizeTwinConfig({
    parts: [
      { id: 'plain' },
      { id: 'tinted', tint: { stops: [RUN_STOP] } },
      { id: 'other', tint: { stops: [] } },
    ],
  })

  /** 验证仅配置染色规则的部件参与筛选。 */
  it('只有配了染色的部件占行', () => {
    expect(tintedParts(MIXED.parts).map((item) => item.id)).toEqual([
      'tinted',
      'other',
    ])
  })

  /** 验证读值按过滤后的部件顺序对齐。 */
  it('按过滤后的序号对齐，没配染色的部件一行都不占', () => {
    expect(stitchPartValues(MIXED.parts, [{ value: 7 }, { value: 8 }])).toEqual(
      {
        tinted: { value: 7 },
        other: { value: 8 },
      },
    )
  })

  /** 验证空输入返回空对象。 */
  it('一行都没喂时给同一个空表引用，不是一堆 undefined 条目', () => {
    expect(stitchPartValues(MIXED.parts, undefined)).toEqual({})
    expect(stitchPartValues(undefined, [{ value: 1 }])).toEqual({})
  })

  /** 验证多余输入行被忽略。 */
  it('喂多出来的行不会凭空造出部件', () => {
    expect(
      Object.keys(
        stitchPartValues(MIXED.parts, [
          { value: 1 },
          { value: 2 },
          { value: 3 },
        ]),
      ),
    ).toEqual(['tinted', 'other'])
  })
})

/** 染色档位图例文本格式化测试。 */
describe('档位在图例上的文字', () => {
  /** 验证优先使用档位自定义说明文本。 */
  it('配了说明就用说明', () => {
    const [only] = tint({ stops: [RUN_STOP] }).stops
    if (only === undefined) throw new Error('造不出档位')

    expect(tintStopText(only)).toBe('运行')
  })

  /** 验证无自定义说明时按匹配条件生成文本。 */
  it('没配说明时按条件拼一句，口径与命中判定一致', () => {
    const rule = tint({
      stops: [
        { id: 'a', match: 'equals', equals: '3' },
        { id: 'b', match: 'range' },
        { id: 'c', match: 'range', from: 80 },
        { id: 'd', match: 'range', to: 60 },
        { id: 'e', match: 'range', from: 60, to: 80 },
      ],
    })

    expect(rule.stops.map(tintStopText)).toEqual([
      '= 3',
      '任意数值',
      '≥ 80',
      '< 60',
      '60 ~ 80',
    ])
  })
})

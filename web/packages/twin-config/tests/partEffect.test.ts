/** @fileoverview 部件状态效果的配置归一化、触发判定与周期强度测试。 */
import { describe, expect, it } from 'vitest'

import { normalizeTwinConfig } from '../src/normalize'
import {
  DEFAULT_PART_EFFECT,
  effectParts,
  normalizePartEffect,
  partEffectActive,
  partEffectIntensity,
} from '../src/partEffect'

/** 部件状态效果配置归一化与序列化测试。 */
describe('部件状态效果配置', () => {
  /** 验证缺省部件不启用状态效果。 */
  it('旧部件缺省没有效果，不凭空激活', () => {
    expect(
      normalizeTwinConfig({ parts: [{ id: 'old' }] }).parts[0]?.effect,
    ).toBeNull()
  })

  /** 验证效果规则与外观染色并存且互不覆盖。 */
  it('保存点位触发效果并保留既有外观与染色', () => {
    const part = normalizeTwinConfig({
      parts: [
        {
          id: 'pump',
          look: { opacity: 0.6, color: '--accent-primary' },
          tint: {
            mode: 'stops',
            stops: [{ match: 'equals', equals: '80', color: '--state-danger' }],
          },
          effect: {
            enabled: true,
            pattern: 'blink',
            threshold: 1,
            color: '--state-warning',
          },
        },
      ],
    }).parts[0]
    expect(part?.effect).toMatchObject({
      enabled: true,
      mode: 'point',
      operator: 'eq',
      threshold: 1,
      pattern: 'blink',
      color: '--state-warning',
      periodMs: 1600,
    })
    expect(part?.look.opacity).toBe(0.6)
    expect(part?.tint?.stops[0]?.equals).toBe('80')
  })

  /** 验证关闭效果仅切换启用位并支持序列化往返。 */
  it('关闭效果仅改变enabled，颜色和触发值可JSON往返', () => {
    const config = normalizeTwinConfig({
      parts: [
        {
          id: 'pump',
          effect: {
            enabled: false,
            threshold: 0,
            color: '--state-danger',
            pattern: 'pulse',
            periodMs: 2000,
          },
        },
      ],
    })
    expect(config.parts[0]?.effect).toMatchObject({
      enabled: false,
      threshold: 0,
      color: '--state-danger',
    })
    expect(normalizeTwinConfig(JSON.parse(JSON.stringify(config)))).toEqual(
      config,
    )
  })
})

/** 状态效果触发与筛选语义测试。 */
describe('效果触发与恢复', () => {
  /** 验证开启语义值触发默认效果规则。 */
  it.each([true, 1, '1', '1.00'])('开启值 %s 触发默认规则', (value) => {
    expect(partEffectActive(DEFAULT_PART_EFFECT, value)).toBe(true)
  })

  /** 验证关闭、空值与不匹配值不触发效果。 */
  it.each([false, 0, '0', 2, null, undefined, '', Number.NaN, {}])(
    '关闭、无数据和未匹配值 %s 不触发',
    (value) => {
      expect(partEffectActive(DEFAULT_PART_EFFECT, value)).toBe(false)
    },
  )

  /** 验证反向阈值仅响应有效零值或假值。 */
  it('反向编码明确配置0，false有效但无数据不是0', () => {
    const effect = { ...DEFAULT_PART_EFFECT, threshold: 0 }
    expect(partEffectActive(effect, false)).toBe(true)
    expect(partEffectActive(effect, '0')).toBe(true)
    expect(partEffectActive(effect, null)).toBe(false)
  })

  /** 验证禁用、缺失及常开模式的触发语义。 */
  it('关闭效果、缺规则与始终模式有独立语义', () => {
    expect(partEffectActive(null, 1)).toBe(false)
    expect(partEffectActive(undefined, 1)).toBe(false)
    expect(
      partEffectActive({ ...DEFAULT_PART_EFFECT, enabled: false }, 1),
    ).toBe(false)
    expect(
      partEffectActive({ ...DEFAULT_PART_EFFECT, mode: 'always' }, undefined),
    ).toBe(true)
  })

  /** 验证禁用及常开效果部件仍保留在绑定列表中。 */
  it('规则关闭和始终触发仍保留原部件绑定行', () => {
    const parts = normalizeTwinConfig({
      parts: [
        { id: 'plain' },
        { id: 'paused', effect: { enabled: false } },
        { id: 'constant', effect: { mode: 'always' } },
      ],
    }).parts
    expect(effectParts(parts).map((part) => part.id)).toEqual([
      'paused',
      'constant',
    ])
  })
})

/** 效果强度周期与参数边界测试。 */
describe('效果周期与配置边界', () => {
  /** 验证闪烁模式周期性切换亮暗强度。 */
  it('闪烁亮暗分明，周期结束重新亮起', () => {
    const effect = { ...DEFAULT_PART_EFFECT, pattern: 'blink' as const }
    expect(
      [0, 400, 800, 1200, 1600].map((time) =>
        partEffectIntensity(effect, time),
      ),
    ).toEqual([1, 1, 0, 0, 1])
  })

  /** 验证呼吸与常亮模式的强度变化规律。 */
  it('呼吸从亮相到谷底再恢复，持续高亮不随时间变化', () => {
    expect(partEffectIntensity(DEFAULT_PART_EFFECT, 0)).toBe(1)
    expect(partEffectIntensity(DEFAULT_PART_EFFECT, 400)).toBeCloseTo(0.5)
    expect(partEffectIntensity(DEFAULT_PART_EFFECT, 800)).toBe(0)
    expect(partEffectIntensity(DEFAULT_PART_EFFECT, 1600)).toBe(1)
    expect(
      partEffectIntensity({ ...DEFAULT_PART_EFFECT, pattern: 'steady' }, 800),
    ).toBe(1)
    expect(partEffectIntensity(DEFAULT_PART_EFFECT, -10)).toBe(1)
    expect(partEffectIntensity(DEFAULT_PART_EFFECT, Number.NaN)).toBe(1)
  })

  /** 验证非法配置回落与数值边界夹取。 */
  it('非法配置回落，强度与周期夹到边界，显式空色保持原色', () => {
    expect(
      normalizePartEffect({
        mode: 'other',
        operator: 'bad',
        pattern: 'noise',
        threshold: 'bad',
      }),
    ).toEqual(DEFAULT_PART_EFFECT)
    expect(
      normalizePartEffect({ color: '', blend: -1, glow: 99, periodMs: 10 }),
    ).toMatchObject({ color: '', blend: 0, glow: 3, periodMs: 600 })
    expect(
      normalizePartEffect({ blend: 99, glow: -2, periodMs: 20000 }),
    ).toMatchObject({ blend: 1, glow: 0, periodMs: 10000 })
  })
})

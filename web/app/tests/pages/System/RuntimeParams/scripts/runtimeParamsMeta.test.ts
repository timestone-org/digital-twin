/**
 * @fileoverview 运行参数元数据：危险方向判定、值格式化、档位语义色与审计来源文案。
 */
import { describe, expect, it } from 'vitest'
import type { RuntimeParamItem } from '@dt/contracts'

import {
  DANGER_TEXT,
  formatParamAudit,
  formatRuntimeParamValue,
  isDangerousChange,
  splitEnvNameSegments,
  tierIntent,
} from '@/pages/System/RuntimeParams/scripts/runtimeParamsMeta'

/**
 * 构造运行参数条目测试数据。
 * @param over 需要覆盖的字段。
 */
function makeItem(over: Partial<RuntimeParamItem> = {}): RuntimeParamItem {
  return {
    section: 'collect',
    key: 'interval_s',
    envName: 'COLLECT_INTERVAL_S',
    writeCode: 'collect:manage',
    label: '周期',
    hint: '',
    kind: 'int',
    unit: 's',
    step: 1,
    minimum: 1,
    maximum: 60,
    tier: 'instant',
    danger: null,
    value: 30,
    defaultValue: 10,
    overridden: true,
    updatedBy: 'u1',
    updatedByName: 'ops',
    updatedAt: null,
    previousValue: 10,
    ...over,
  }
}

/** 危险变更方向判定。 */
describe('危险方向', () => {
  /** 验证 off 方向仅在由开改关时判定为危险。 */
  it('`off` 只在由开改关时命中，反方向放行', () => {
    expect(isDangerousChange('off', true, false)).toBe(true)
    expect(isDangerousChange('off', false, true)).toBe(false)
  })

  /** 验证 on 方向仅在由关改开时判定为危险。 */
  it('⚠ `on` 只在由关改开时命中——保留期清理打开才开始真删行', () => {
    expect(isDangerousChange('on', false, true)).toBe(true)
    expect(isDangerousChange('on', true, false)).toBe(false)
  })

  /** 验证 decrease 方向按数值减小判定为危险。 */
  it('`decrease` 看数值方向', () => {
    expect(isDangerousChange('decrease', 24, 0)).toBe(true)
    expect(isDangerousChange('decrease', 0, 24)).toBe(false)
  })

  /** 验证未登记方向或取值未变更时不判定为危险。 */
  it('没登记方向的项、以及压根没改的项，一律不弹', () => {
    expect(isDangerousChange(null, true, false)).toBe(false)
    expect(isDangerousChange('off', true, true)).toBe(false)
  })

  /** 验证所有危险方向均配置了后果提示文案。 */
  it('三个方向都有后果文案：缺一条会把提示渲染成 undefined', () => {
    for (const danger of ['off', 'on', 'decrease']) {
      expect(DANGER_TEXT[danger]).toBeTruthy()
    }
  })
})

/** 值、档位语义色与审计来源文案格式化。 */
describe('值、档位与审计文案格式化', () => {
  /** 验证空值、布尔值、空串与普通值的格式化结果。 */
  it('统一格式化空、布尔与普通取值', () => {
    expect(formatRuntimeParamValue(null)).toBe('—')
    expect(formatRuntimeParamValue(true)).toBe('开')
    expect(formatRuntimeParamValue(false)).toBe('关')
    expect(formatRuntimeParamValue('')).toBe('空')
    expect(formatRuntimeParamValue(42)).toBe('42')
  })

  /** 验证即时与非即时档位返回对应语义色。 */
  it('档位语义色区分即时与非即时', () => {
    expect(tierIntent('instant')).toBe('success')
    expect(tierIntent('reconnect')).toBe('warning')
    expect(tierIntent('restart')).toBe('warning')
  })

  /** 验证审计来源文案覆盖未覆盖、有操作者与未知操作者场景。 */
  it('审计来源文案覆盖未覆盖、有操作者与无操作者三种情况', () => {
    expect(formatParamAudit(makeItem({ overridden: false }))).toBeNull()
    expect(formatParamAudit(makeItem())).toBe('由 ops 改自 10 s')
    expect(
      formatParamAudit(
        makeItem({ updatedByName: null, unit: '', previousValue: true }),
      ),
    ).toBe('修改者未知 · 原值 开')
    expect(
      formatParamAudit(
        makeItem({ updatedByName: 'alice', previousValue: null }),
      ),
    ).toBe('由 alice 改自 —')
  })

  /** 验证环境变量名按下划线切分并在非末段标记可断点，拼接后与原名逐字一致。 */
  it('按 _ 语义切分环境变量名且不改变原文字符', () => {
    const segments = splitEnvNameSegments('KNOWLEDGE_EMBEDDING_DIMENSIONS')
    expect(segments).toEqual([
      { key: '0-KNOWLEDGE_', text: 'KNOWLEDGE_', hasBreak: true },
      { key: '1-EMBEDDING_', text: 'EMBEDDING_', hasBreak: true },
      { key: '2-DIMENSIONS', text: 'DIMENSIONS', hasBreak: false },
    ])
    expect(segments.map((item) => item.text).join('')).toBe(
      'KNOWLEDGE_EMBEDDING_DIMENSIONS',
    )
    expect(splitEnvNameSegments('TIMEOUT')).toEqual([
      { key: '0-TIMEOUT', text: 'TIMEOUT', hasBreak: false },
    ])
  })
})

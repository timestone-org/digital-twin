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
  tierIntent,
} from '@/pages/System/RuntimeParams/scripts/runtimeParamsMeta'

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

describe('危险方向', () => {
  it('`off` 只在由开改关时命中，反方向放行', () => {
    expect(isDangerousChange('off', true, false)).toBe(true)
    expect(isDangerousChange('off', false, true)).toBe(false)
  })

  it('⚠ `on` 只在由关改开时命中——保留期清理打开才开始真删行', () => {
    expect(isDangerousChange('on', false, true)).toBe(true)
    expect(isDangerousChange('on', true, false)).toBe(false)
  })

  it('`decrease` 看数值方向', () => {
    expect(isDangerousChange('decrease', 24, 0)).toBe(true)
    expect(isDangerousChange('decrease', 0, 24)).toBe(false)
  })

  it('没登记方向的项、以及压根没改的项，一律不弹', () => {
    expect(isDangerousChange(null, true, false)).toBe(false)
    expect(isDangerousChange('off', true, true)).toBe(false)
  })

  it('三个方向都有后果文案：缺一条会把提示渲染成 undefined', () => {
    for (const danger of ['off', 'on', 'decrease']) {
      expect(DANGER_TEXT[danger]).toBeTruthy()
    }
  })
})

describe('值、档位与审计文案格式化', () => {
  it('统一格式化空、布尔与普通取值', () => {
    expect(formatRuntimeParamValue(null)).toBe('—')
    expect(formatRuntimeParamValue(true)).toBe('开')
    expect(formatRuntimeParamValue(false)).toBe('关')
    expect(formatRuntimeParamValue('')).toBe('空')
    expect(formatRuntimeParamValue(42)).toBe('42')
  })

  it('档位语义色区分即时与非即时', () => {
    expect(tierIntent('instant')).toBe('success')
    expect(tierIntent('reconnect')).toBe('warning')
    expect(tierIntent('restart')).toBe('warning')
  })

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
})

/**
 * @fileoverview 模块状态计算、必绑槽缺口统计与浮层显示策略测试。
 */
import type { BindingSpec } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  computeModuleStatus,
  countUnboundRequired,
  hasVisibleStaleData,
  resolveOverlayStatus,
  showsStatusOverlay,
} from '../src/moduleStatus'
import type { ModuleValuesTally } from '../src/moduleValues'
import { fakeBinding } from '../src/testing/fixtures'

// 空槽位计数基准
const EMPTY_TALLY: ModuleValuesTally = {
  bound: 0,
  ok: 0,
  sampled: 0,
  empty: 0,
  pending: 0,
  error: 0,
}

/**
 * 基于空计数构造测试用槽位计数对象。
 * @param patch 需要覆盖的计数项
 */
function tally(patch: Partial<ModuleValuesTally>): ModuleValuesTally {
  return { ...EMPTY_TALLY, ...patch }
}

// 必绑数组槽声明夹具
const REQUIRED_ROWS: BindingSpec = {
  key: 'rows',
  label: '行',
  dataType: 'number',
  isRequired: true,
  isArray: true,
  arrayFields: [{ key: 'value', label: '数值', dataType: 'number' }],
}

// 可选标量槽声明夹具
const OPTIONAL_POWER: BindingSpec = {
  key: 'power',
  label: '功率',
  dataType: 'number',
}

/** 验证必绑槽未绑定缺口统计规则。 */
describe('必绑槽的缺口', () => {
  /** 验证必绑槽没有任何绑定时计为缺口。 */
  it('必绑槽一条绑定都没有就是缺口', () => {
    expect(countUnboundRequired([REQUIRED_ROWS], [])).toBe(1)
  })

  /** 验证数组行子槽绑定满足对应必绑数组槽。 */
  it('数组行配上了就算这个槽配过了', () => {
    const bindings = [
      fakeBinding({ id: 'b1', fieldKey: 'rows[0].value', sourceKind: 'opcua' }),
    ]

    expect(countUnboundRequired([REQUIRED_ROWS], bindings)).toBe(0)
  })

  /** 验证未绑定的可选槽不计为缺口。 */
  it('非必绑的槽没配也不算缺口', () => {
    expect(countUnboundRequired([OPTIONAL_POWER], [])).toBe(0)
  })

  /** 验证同前缀的其他槽键不满足必绑数组槽。 */
  it('同名前缀的别的槽不算配上', () => {
    const bindings = [
      fakeBinding({ id: 'b1', fieldKey: 'rowsTotal', sourceKind: 'opcua' }),
    ]

    expect(countUnboundRequired([REQUIRED_ROWS], bindings)).toBe(1)
  })
})

/** 验证模块状态优先级计算规则。 */
describe('状态阶梯', () => {
  /** 验证存在过期按需数据时返回 stale 状态。 */
  it('按需读取已过期时保留值并标 stale，不依赖实时通道是否连接', () => {
    expect(
      computeModuleStatus({
        unboundRequiredCount: 0,
        tally: tally({ bound: 1, ok: 1 }),
        hasStaleData: true,
      }),
    ).toBe('stale')
  })
  /** 验证无绑定模块为 connected 状态。 */
  it('没有绑定的模块是正常态', () => {
    expect(
      computeModuleStatus({ unboundRequiredCount: 0, tally: EMPTY_TALLY }),
    ).toBe('connected')
  })

  /** 验证所有槽均取到值时为 connected 状态。 */
  it('全部槽都取到了值是正常态', () => {
    expect(
      computeModuleStatus({
        unboundRequiredCount: 0,
        tally: tally({ bound: 2, ok: 2 }),
      }),
    ).toBe('connected')
  })

  /** 验证已绑定但无有效值时为 empty 状态。 */
  it('绑了但一个值都没有是空态', () => {
    expect(
      computeModuleStatus({
        unboundRequiredCount: 0,
        tally: tally({ bound: 1, empty: 1 }),
      }),
    ).toBe('empty')
  })

  /** 验证仍有槽等待首帧时为 loading 状态。 */
  it('还有槽在等首帧是加载态', () => {
    expect(
      computeModuleStatus({
        unboundRequiredCount: 0,
        tally: tally({ bound: 2, ok: 1, pending: 1 }),
      }),
    ).toBe('loading')
  })

  /** 验证槽位错误优先级高于等待首帧。 */
  it('有槽取不到时压过等首帧：读不到比还没到更该说', () => {
    expect(
      computeModuleStatus({
        unboundRequiredCount: 0,
        tally: tally({ bound: 2, ok: 1, error: 1, pending: 1 }),
      }),
    ).toBe('error')
  })

  /** 验证已有值的正常状态不受更新频率影响。 */
  it('值很久没变不影响状态：有值就是正常', () => {
    expect(
      computeModuleStatus({
        unboundRequiredCount: 0,
        tally: tally({ bound: 2, ok: 2 }),
      }),
    ).toBe('connected')
  })

  /** 验证未绑定必绑槽优先级高于槽位错误。 */
  it('必绑槽没配压过取数失败：先把没配的配上，取数才谈得上', () => {
    expect(
      computeModuleStatus({
        unboundRequiredCount: 1,
        tally: tally({ bound: 1, error: 1 }),
      }),
    ).toBe('unbound')
  })

  /** 验证渲染错误拥有最高优先级。 */
  it('渲染失败压过一切', () => {
    expect(
      computeModuleStatus({
        hasRenderError: true,
        unboundRequiredCount: 1,
        tally: tally({ bound: 1, ok: 1 }),
      }),
    ).toBe('error')
  })
})

/** 验证连接断开时的 stale 判定与优先级规则。 */
describe('通道断了：数据可能过期', () => {
  /** 验证连接断开且存在采样值时判为 stale。 */
  it('通道断了而屏上还挂着推来的值，就是陈旧', () => {
    expect(
      computeModuleStatus({
        unboundRequiredCount: 0,
        tally: tally({ bound: 1, ok: 1, sampled: 1 }),
        connectionState: 'reconnecting',
      }),
    ).toBe('stale')
  })

  /** 验证非 open 连接状态均视为断开并触发 stale。 */
  it.each(['connecting', 'reconnecting', 'closed', 'error'] as const)(
    '只有 open 算通，%s 一律算断',
    (state) => {
      expect(
        computeModuleStatus({
          unboundRequiredCount: 0,
          tally: tally({ bound: 1, ok: 1, sampled: 1 }),
          connectionState: state,
        }),
      ).toBe('stale')
    },
  )

  /** 验证连接处于 open 状态时保持 connected。 */
  it('通道连着就是正常态', () => {
    expect(
      computeModuleStatus({
        unboundRequiredCount: 0,
        tally: tally({ bound: 1, ok: 1, sampled: 1 }),
        connectionState: 'open',
      }),
    ).toBe('connected')
  })

  /** 验证缺少连接状态时不误判为断开。 */
  it('⚠ 缺席不等于断开：设计态与独立渲染永不降档', () => {
    expect(
      computeModuleStatus({
        unboundRequiredCount: 0,
        tally: tally({ bound: 1, ok: 1, sampled: 1 }),
      }),
    ).toBe('connected')
  })

  /** 验证无采样值时连接断开不判为 stale。 */
  it('⚠ 一个推来的值都没有时不叫陈旧：常量槽不会因为通道断了就过期', () => {
    expect(
      computeModuleStatus({
        unboundRequiredCount: 0,
        tally: tally({ bound: 1, ok: 1 }),
        connectionState: 'closed',
      }),
    ).toBe('connected')
  })

  /** 验证空态优先于连接断开产生的 stale。 */
  it('⚠ 一个值都没有时该说空态，不该说「可能过期」', () => {
    expect(
      computeModuleStatus({
        unboundRequiredCount: 0,
        tally: tally({ bound: 1, empty: 1 }),
        connectionState: 'closed',
      }),
    ).toBe('empty')
  })

  /** 验证加载态优先于连接断开产生的 stale。 */
  it('还在等首帧时说加载中，不说过期', () => {
    expect(
      computeModuleStatus({
        unboundRequiredCount: 0,
        tally: tally({ bound: 2, ok: 1, sampled: 1, pending: 1 }),
        connectionState: 'closed',
      }),
    ).toBe('loading')
  })

  /** 验证必绑槽缺失优先于 stale。 */
  it('硬问题压过陈旧：必绑槽没配来源', () => {
    expect(
      computeModuleStatus({
        unboundRequiredCount: 1,
        tally: tally({ bound: 2, ok: 1, sampled: 1 }),
        connectionState: 'closed',
      }),
    ).toBe('unbound')
  })

  /** 验证取数错误优先于 stale。 */
  it('硬问题压过陈旧：有槽取不到', () => {
    expect(
      computeModuleStatus({
        unboundRequiredCount: 0,
        tally: tally({ bound: 2, ok: 1, sampled: 1, error: 1 }),
        connectionState: 'closed',
      }),
    ).toBe('error')
  })

  /** 验证渲染失败优先于 stale。 */
  it('硬问题压过陈旧：渲染失败', () => {
    expect(
      computeModuleStatus({
        hasRenderError: true,
        unboundRequiredCount: 0,
        tally: tally({ bound: 1, ok: 1, sampled: 1 }),
        connectionState: 'closed',
      }),
    ).toBe('error')
  })
})

/** 验证模块状态浮层的显示与角标解析规则。 */
describe('要不要盖整格', () => {
  /** 验证自管状态模块在 stale 状态下仍显示角标浮层。 */
  it('自报交代状态的模块，陈旧那一档也照样放行——角标不盖格', () => {
    expect(showsStatusOverlay(true, 'stale')).toBe(true)
  })

  /** 验证自管状态模块对错误与加载状态不显示浮层。 */
  it('自报交代状态的模块，其余能自己画的档次不放行', () => {
    expect(showsStatusOverlay(true, 'error')).toBe(false)
    expect(showsStatusOverlay(true, 'loading')).toBe(false)
  })

  /** 验证非自管状态模块由浮层呈现各类状态。 */
  it('没自报的模块一律由浮层交代', () => {
    expect(showsStatusOverlay(false, 'stale')).toBe(true)
    expect(showsStatusOverlay(false, 'unbound')).toBe(true)
  })

  /** 验证自管状态模块存在可见陈旧读数时显示 stale 角标。 */
  it('自报模块在兄弟槽 error/loading 且存在可见陈旧读数时，浮层挂 stale 角标', () => {
    const staleWithError = {
      unboundRequiredCount: 0,
      tally: tally({ bound: 2, ok: 1, error: 1 }),
      hasStaleData: true,
    }
    expect(hasVisibleStaleData(staleWithError)).toBe(true)
    expect(resolveOverlayStatus(true, 'error', staleWithError)).toBe('stale')

    const downChannelWithPending = {
      unboundRequiredCount: 0,
      tally: tally({ bound: 2, ok: 1, sampled: 1, pending: 1 }),
      connectionState: 'reconnecting' as const,
    }
    expect(hasVisibleStaleData(downChannelWithPending)).toBe(true)
    expect(resolveOverlayStatus(true, 'loading', downChannelWithPending)).toBe(
      'stale',
    )

    const noVisibleOk = {
      unboundRequiredCount: 0,
      tally: tally({ bound: 2, ok: 0, error: 1, pending: 1 }),
      hasStaleData: true,
      connectionState: 'closed' as const,
    }
    expect(hasVisibleStaleData(noVisibleOk)).toBe(false)
    expect(resolveOverlayStatus(true, 'error', noVisibleOk)).toBeNull()
  })
})

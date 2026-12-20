/**
 * @fileoverview 校验绑定值核对报告的状态分级、数据变换、分页筛选与历史序列验收规则。
 */
import { describe, expect, it } from 'vitest'
import type { BindingView, PointSample } from '@dt/contracts'
import { computeModuleValues } from '@dt/runtime'
import { createBindingReader } from '@/runtime/bindingReader'

import type { BindingRowInput } from '@/features/ai/bindingReport'
import { pairRows, valueReport } from '@/features/ai/valueReport'
import { bindingReportQuery } from '@/features/ai/bindingReportQuery'

/**
 * 构造测试用的绑定行描述对象。
 * @param fieldKey 字段键名
 * @param label 显示标签
 */
function row(fieldKey: string, label: string): BindingRowInput {
  return { slotKey: 'itemValues', index: 0, fieldKey, label, entityId: 'e1' }
}

/**
 * 构造可覆盖字段的测试绑定视图。
 * @param fieldKey 字段键名
 * @param patch 需要覆盖的绑定属性
 */
function binding(
  fieldKey: string,
  patch: Partial<BindingView> = {},
): BindingView {
  return {
    id: `b-${fieldKey}`,
    fieldKey,
    sourceKind: 'opcua',
    nodeKey: 's:p1',
    staticValueJson: null,
    computeJson: null,
    detailJson: null,
    transformJson: null,
    ...patch,
  }
}

// 预置的正常质量点位采样数据
const READING: PointSample = {
  state: 'ok',
  value: 42,
  timestampMs: Date.UTC(2026, 7, 28, 1, 2, 3),
  quality: 'good',
}

/**
 * 生成单行绑定列表的值核对报告。
 * @param bindings 待核对的绑定列表
 * @param read 按节点键读取采样值的回调
 */
function report(
  bindings: readonly BindingView[],
  read: (nodeKey: string) => PointSample | undefined = () => undefined,
) {
  return valueReport({
    rows: pairRows([row('a', '1 号机组温度')], bindings),
    read,
  })
}

/** 测试绑定值报告在四档状态下的分类规则。 */
describe('四档取数结论', () => {
  /** 验证坏质量样本保留原始证据且不提供有效显示值。 */
  it('坏质量保留原始证据，画布和工具均不提供可用显示值', () => {
    const bound = binding('a', { transformJson: { scale: 0.001 } })
    /** 返回固定坏质量采样值。 */
    const read = (): PointSample => ({
      ...READING,
      value: 1000,
      quality: 'bad',
    })
    const rendered = computeModuleValues({
      specs: [],
      bindings: [bound],
      read: createBindingReader(read),
    })
    const item = report([bound], read).items[0]
    expect(item).toMatchObject({
      value: null,
      raw_value: 1000,
      quality: 'bad',
      status: 'unavailable',
    })
    expect(rendered.slots.a?.state).toBe('error')
  })
  /** 验证坏质量与不确定质量不会被判定为有效验收。 */
  it.each(['bad', 'uncertain'] as const)(
    '质量为 %s 时不得声称有效验收',
    (quality) => {
      expect(
        report([binding('a')], () => ({ ...READING, quality })).items[0],
      ).toMatchObject({
        quality,
        raw_value: 42,
        status: quality === 'bad' ? 'unavailable' : 'uncertain',
      })
    },
  )
  /** 验证有效采样值携带数值、元数据与 UTC RFC3339 时间戳。 */
  it('有值时带上值与采样时刻，时刻是 UTC RFC3339', () => {
    const found = report([binding('a')], () => READING)
    expect(found.items[0]).toMatchObject({
      status: 'has_value',
      value: 42,
      at: '2026-08-28T01:02:03.000Z',
      entity: '1 号机组温度',
      node_key: 's:p1',
      source_kind: 'opcua',
    })
  })

  /** 验证尚无首帧采样数据的绑定归类为 waiting。 */
  it('订上了还没来第一帧是 waiting，不是取不到', () => {
    expect(report([binding('a')]).items[0]).toMatchObject({
      status: 'waiting',
      at: null,
    })
  })

  /** 验证读取失败的绑定归类为 unavailable 并保留错误说明。 */
  it('取不到是 unavailable，并把现场报的原因带上', () => {
    const found = report([binding('a')], () => ({
      state: 'error',
      errorMessage: '采集器断了',
    }))
    expect(found.items[0]).toMatchObject({
      status: 'unavailable',
      note: '采集器断了',
    })
  })

  /** 验证未配置绑定来源时归类为 unbound 并计入未绑定总数。 */
  it('一条来源都没配是 unbound，并计进 unbound_count', () => {
    const found = report([])
    expect(found.items[0]?.status).toBe('unbound')
    expect(found.unbound_count).toBe(1)
  })

  /** 验证缺少节点键的实时绑定归类为未绑定并给出说明。 */
  it('实时绑定还没挑点位也算没配来源，说得出是哪一种', () => {
    const found = report([binding('a', { nodeKey: null })])
    expect(found.items[0]).toMatchObject({
      status: 'unbound',
      note: '实时绑定尚未选择点位',
    })
  })
})

/** 测试枚举映射、变换、常量、历史与派生等来源的报告规则。 */
describe('非实时的那几种来源', () => {
  /** 验证枚举值按清单映射显示并保留原始数值。 */
  it('枚举值复用模块清单映射并保留原始数值', () => {
    const found = valueReport({
      rows: pairRows(
        [row('a', '状态')],
        [binding('a')],
        [
          {
            key: 'a',
            label: '状态',
            dataType: 'enum',
            enumMap: { '1': 'running' },
          },
        ],
      ),
      read: () => ({ ...READING, value: 1 }),
    })
    expect(found.items[0]).toMatchObject({ raw_value: 1, value: 'running' })
  })
  /** 验证实时与常量读值均应用缩放、偏移与取整并保留原值。 */
  it.each(['opcua', 'static'] as const)(
    '%s 读值使用画布的缩放、偏移和取整，保留原值',
    (sourceKind) => {
      const found = report(
        [
          binding('a', {
            sourceKind,
            staticValueJson: 1000,
            transformJson: { scale: 0.001, offset: 0.25, round: 1 },
          }),
        ],
        () => ({ ...READING, value: 1000 }),
      )
      expect(found.items[0]).toMatchObject({
        raw_value: 1000,
        value: 1.3,
        status: 'has_value',
      })
    },
  )

  /** 验证常量绑定直接返回数值且不含采样时刻。 */
  it('常量就地给值，没有采样时刻', () => {
    const found = report([
      binding('a', { sourceKind: 'static', nodeKey: null, staticValueJson: 5 }),
    ])
    expect(found.items[0]).toMatchObject({
      status: 'has_value',
      value: 5,
      at: null,
    })
  })

  /** 验证常量零值被视为有效读数。 */
  it('常量 0 是合法读数，不许当成没配过', () => {
    const found = report([
      binding('a', { sourceKind: 'static', nodeKey: null, staticValueJson: 0 }),
    ])
    expect(found.items[0]).toMatchObject({ status: 'has_value', value: 0 })
  })

  /** 验证常量值为 null 时视为未绑定。 */
  it('常量写着 null 是没配过，不是「值是空」', () => {
    const found = report([
      binding('a', {
        sourceKind: 'static',
        nodeKey: null,
        staticValueJson: null,
      }),
    ])
    expect(found.items[0]?.status).toBe('unbound')
  })

  /** 验证缺少序列读取能力时历史绑定明确标注无法验收。 */
  it('没有序列快照接口时明确说明无法验收', () => {
    const found = report([binding('a', { sourceKind: 'archive' })])
    expect(found.items[0]).toMatchObject({
      status: 'unavailable',
      note: '当前工作面未提供历史序列快照，无法验收',
    })
  })

  /** 验证派生绑定给出就地计算的说明。 */
  it('派生值由渲染层就地算，同样说得出为什么这里没有', () => {
    const found = report([binding('a', { sourceKind: 'computed' })])
    expect(found.items[0]?.note).toBe('派生值由渲染层就地算')
  })
})

/** 测试报告条数上限、过滤与分页游标规则。 */
describe('条数上限', () => {
  /** 验证大量行场景下支持按实体筛选并分页续读。 */
  it('单一场景第201行可按实体筛选并续读，保持原槽键', () => {
    const rows = Array.from({ length: 201 }, (_, index) => ({
      ...row(`values[${String(index)}].value`, `设备${String(index)}`),
      entityId: 'device::temperature',
    }))
    const found = valueReport({
      rows: pairRows(rows, []),
      read: () => undefined,
      query: bindingReportQuery({
        entity_id: 'device',
        offset: 200,
        limit: 20,
      }),
    })
    expect(found).toMatchObject({
      total: 201,
      returned: 1,
      offset: 200,
      has_more: false,
      next_offset: null,
    })
    expect(found.items[0]?.field_key).toBe('values[200].value')
  })

  /** 验证关键字过滤先于分页执行并返回正确偏移。 */
  it('读数分页在过滤之后进行，并返回实际下一位置', () => {
    const found = valueReport({
      rows: pairRows([row('a', '甲'), row('b', '乙'), row('c', '乙')], []),
      read: () => undefined,
      query: bindingReportQuery({ keyword: '乙', limit: 1 }),
    })
    expect(found).toMatchObject({
      total: 2,
      returned: 1,
      next_offset: 1,
      has_more: true,
    })
    expect(found.items[0]?.field_key).toBe('b')
  })
  /** 验证超出上限时截断结果并标注截断标志。 */
  it('超过上限时截断并说出来', () => {
    const rows = [row('a', '甲'), row('b', '乙'), row('c', '丙')]
    const found = valueReport({
      rows: pairRows(rows, []),
      read: () => undefined,
      maxItems: 2,
    })
    expect(found.items).toHaveLength(2)
    expect(found.is_truncated).toBe(true)
  })

  /** 验证未超出上限时截断标志为 false。 */
  it('没超时不谎报截断', () => {
    expect(report([]).is_truncated).toBe(false)
  })
})

/** 测试同行同名字段键配对不互相覆盖的规则。 */
describe('行与绑定成对进来', () => {
  /** 验证不同卡片上的同名字段键各自保留独立绑定。 */
  it('两处同名的 fieldKey 各读各的绑定，不互相盖', () => {
    const found = valueReport({
      rows: [
        ...pairRows([row('a', '甲卡 · 温度')], [binding('a')]),
        ...pairRows(
          [row('a', '乙卡 · 温度')],
          [binding('a', { nodeKey: 's:other' })],
        ),
      ],
      read: () => undefined,
    })
    expect(found.items.map((one) => one.node_key)).toEqual(['s:p1', 's:other'])
  })
})

/** 测试历史序列与数据集绑定的覆盖范围和空窗口判定。 */
describe('历史序列验收', () => {
  /** 验证序列报告保留点数、时间范围、截断与陈旧状态。 */
  it('复用渲染序列并给出实际覆盖范围和截断', () => {
    const bound = binding('a', {
      sourceKind: 'archive',
      detailJson: { nodeKey: 's:p', range: { lastWindow: '7d' } },
    })
    const found = valueReport({
      rows: pairRows([row('a', '温度')], [bound]),
      read: () => undefined,
      readSeries: () => ({
        state: 'ok',
        value: 2,
        points: [
          { t: 1000, v: 1 },
          { t: 2000, v: 2 },
        ],
        isTruncated: true,
        truncatedSide: 'early',
        isStale: true,
      }),
    })
    expect(found.items[0]).toMatchObject({
      status: 'has_value',
      series: {
        point_count: 2,
        from: '1970-01-01T00:00:01.000Z',
        to: '1970-01-01T00:00:02.000Z',
        is_truncated: true,
        truncated_side: 'early',
        is_stale: true,
      },
    })
  })
  /** 验证空时间窗口报告为 empty 而非取数失败。 */
  it('空窗口与取数失败分开', () => {
    const bound = binding('a', { sourceKind: 'dataset' })
    const found = valueReport({
      rows: pairRows([row('a', '产量')], [bound]),
      read: () => undefined,
      readSeries: () => ({ state: 'ok', value: null, points: [] }),
    })
    expect(found.items[0]?.status).toBe('empty')
    expect(found.items[0]?.note).toContain('窗口')
  })
})

/** 验证不同序列读数状态映射到对应的报告状态。 */
it.each([
  [undefined, 'unavailable'],
  [{ state: 'pending' }, 'waiting'],
  [{ state: 'error', message: '取数失败' }, 'unavailable'],
] as const)('序列读数状态 %s 原样解释', (slot, status) => {
  const bound = binding('a', { sourceKind: 'archive' })
  expect(
    valueReport({
      rows: pairRows([row('a', '温度')], [bound]),
      read: () => undefined,
      readSeries: () => slot,
    }).items[0]?.status,
  ).toBe(status)
})

/** 验证历史序列末值应用定值变换。 */
it('历史末值使用与图表一致的定值变换', () => {
  const bound = binding('a', {
    sourceKind: 'archive',
    transformJson: { scale: 0.001 },
  })
  expect(
    valueReport({
      rows: pairRows([row('a', '压力')], [bound]),
      read: () => undefined,
      readSeries: () => ({
        state: 'ok',
        value: 1000,
        points: [{ t: 1, v: 1000 }],
      }),
    }).items[0]?.value,
  ).toBe(1)
})

/** 验证实时点位末值应用定值变换。 */
it('实时点位末值与画布一样过定值变换', () => {
  const bound = binding('a', { transformJson: { scale: 0.001 } })
  const reading: PointSample = { ...READING, value: 12_000 }
  expect(report([bound], () => reading).items[0]?.value).toBe(12)
})

/** 验证常量绑定值应用定值变换。 */
it('常量绑定同样过定值变换', () => {
  const bound = binding('a', {
    sourceKind: 'static',
    nodeKey: null,
    staticValueJson: 5,
    transformJson: { offset: 1 },
  })
  expect(report([bound]).items[0]?.value).toBe(6)
})

/** 测试点位质量与连接状态在报告中的保留规则。 */
describe('点位质量与连接状态', () => {
  /** 验证坏质量读数保留采样时刻且清空可用值。 */
  it('坏质量读数保留采样时刻且无法作为当前值', () => {
    const found = report([binding('a')], () => ({ ...READING, quality: 'bad' }))
    expect(found.items[0]).toMatchObject({
      status: 'unavailable',
      value: null,
      at: '2026-08-28T01:02:03.000Z',
    })
  })
  /** 验证陈旧读数保留数值、采样时刻、陈旧标记与原因。 */
  it('陈旧读数保留数值、采样时刻与原因', () => {
    const found = report([binding('a')], () => ({
      ...READING,
      state: 'stale',
      errorMessage: '采集源离线',
    }))
    expect(found.items[0]).toMatchObject({
      value: 42,
      is_stale: true,
      at: '2026-08-28T01:02:03.000Z',
      note: '采集源离线',
    })
  })
})

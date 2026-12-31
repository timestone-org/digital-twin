/**
 * @fileoverview 验证建模报告整包与各类报告块的解析及缺省降级行为。
 */
import { describe, expect, it } from 'vitest'

import {
  axisOf,
  binsOf,
  breakdownOf,
  cellsOf,
  columnsOf,
  fitsOf,
  isBlockKind,
  recordOf,
  reportOf,
  rowsOf,
  structureOf,
} from '@/pages/Modeling/Canvas/scripts/reportBlocks'

/** 整包报告解析测试组。 */
describe('整包讲解', () => {
  /** 验证空报告值安全解析为空块集合。 */
  it('没记讲解的运行读成零个块，不是抛错', () => {
    expect(reportOf(null)).toEqual({ blocks: [], dropped: [], note: '' })
    expect(reportOf(undefined).blocks).toEqual([])
  })

  /** 验证报告块字段与降档留痕信息正确解析。 */
  it('块的七个字段照读，降档留痕也读出来', () => {
    const report = reportOf({
      blocks: [
        {
          kind: 'rows',
          zone: 'charts',
          port: 'train',
          title: '行数账',
          tier: 2,
          payload: { before: 3, is_primary: true },
        },
      ],
      dropped: ['载荷热力'],
      note: '讲解太长',
    })

    expect(report.blocks[0]).toEqual({
      kind: 'rows',
      zone: 'charts',
      port: 'train',
      title: '行数账',
      tier: 2,
      isPrimary: true,
      payload: { before: 3, is_primary: true },
    })
    expect(report.dropped).toEqual(['载荷热力'])
    expect(report.note).toBe('讲解太长')
  })

  /** 验证主次标记缺失时保留为空值并与显式 false 区分。 */
  it('主次没标时是 null，标了 false 时就是 false', () => {
    const marks = reportOf({
      blocks: [
        { kind: 'bins', zone: 'charts', payload: {} },
        { kind: 'bins', zone: 'charts', payload: { is_primary: false } },
        { kind: 'bins', zone: 'charts', payload: { is_primary: true } },
      ],
    }).blocks.map((block) => block.isPrimary)

    expect(marks).toEqual([null, false, true])
  })

  /** 验证未知分区归入默认区并保留原始块类型名称。 */
  it('认不出的分区摆进第一区，种类原样留着', () => {
    const block = reportOf({
      blocks: [{ kind: '将来某种', zone: '将来某区' }],
    }).blocks[0]

    expect(block?.zone).toBe('step')
    expect(block?.kind).toBe('将来某种')
    expect(block?.payload).toEqual({})
  })

  /** 验证非对象整包数据安全降级为空报告。 */
  it('整包不是对象时读成零个块', () => {
    expect(reportOf(recordOf('坏了')).blocks).toEqual([])
    expect(recordOf([1, 2])).toEqual({})
  })

  /** 验证报告块类型守卫正确区分合法与非法值。 */
  it('八种种类认得出，别的认不出', () => {
    expect(isBlockKind('structure')).toBe(true)
    expect(isBlockKind('structures')).toBe(false)
  })
})

/** 行数变化账单块解析测试组。 */
describe('行数账', () => {
  /** 验证缺失计数补零而缺失比例保留为空值。 */
  it('缺字段的记成 0，比例缺了记成 null 不是 0', () => {
    const counts = rowsOf({ before: 12 })

    expect(counts.before).toBe(12)
    expect(counts.after).toBe(0)
    expect(counts.ratioConfigured).toBeNull()
    expect(counts.funnel).toEqual([])
  })

  /** 验证配置比例与实际达成比例独立解析。 */
  it('配的比例与实际达成的比例分开读', () => {
    const counts = rowsOf({
      ratio_configured: 0.2,
      ratio_actual: 0.31,
      dropped_blank: 7,
      funnel: [{ label: '窗口命中' }],
      by_column: [{ key: 'temp' }],
    })

    expect(counts.ratioConfigured).toBe(0.2)
    expect(counts.ratioActual).toBe(0.31)
    expect(counts.droppedBlank).toBe(7)
    expect(counts.funnel[0]).toEqual({ label: '窗口命中' })
    expect(counts.byColumn).toHaveLength(1)
  })
})

/** 列变化块解析测试组。 */
describe('列的去向', () => {
  /** 验证新增列、移除列与原因文案正确解析。 */
  it('多出来的与少掉的分开读，理由照抄', () => {
    const change = columnsOf({
      added: ['pc1', 'pc2'],
      removed: ['湿度'],
      kept: 6,
      dtype_before: [{ key: 'temp', dtype: 'text' }],
      reason: '空值率超阈值',
    })

    expect(change.added).toEqual(['pc1', 'pc2'])
    expect(change.removed).toEqual(['湿度'])
    expect(change.kept).toBe(6)
    expect(change.dtypeBefore).toHaveLength(1)
    expect(change.reason).toBe('空值率超阈值')
  })

  /** 验证非字符串列名降级为空串而不丢弃整块。 */
  it('列名不是字符串时读成空串，不把整块丢掉', () => {
    expect(columnsOf({ added: [1] }).added).toEqual([''])
  })
})

/** 单元格修改块解析测试组。 */
describe('改过的格', () => {
  /** 验证原值样例保留数值和文本并将其他类型转为空值。 */
  it('原值样例里数与文本都留着，别的记成 null', () => {
    const changes = cellsOf({
      by_column: [
        { key: 'temp', changed: 3, low: -1, high: 2, samples: ['--', 5, {}] },
      ],
    })

    expect(changes[0]?.samples).toEqual(['--', 5, null])
    expect(changes[0]?.changed).toBe(3)
    expect(changes[0]?.low).toBe(-1)
  })

  /** 验证缺少上下界时保留为空值而不补零。 */
  it('没有上下界时留 null，不写成 0', () => {
    expect(cellsOf({ by_column: [{ key: 'a' }] })[0]?.high).toBeNull()
  })
})

/** 拟合参数块解析测试组。 */
describe('拟合出来的东西', () => {
  /** 验证训练行数与总行数分开解析。 */
  it('训练行数与总行数分开读', () => {
    const fits = fitsOf({
      method: 'zscore',
      train_rows: 800,
      total_rows: 1000,
      by_column: [{ key: 'temp', params: { mean: 1 } }],
    })

    expect(fits.trainRows).toBe(800)
    expect(fits.totalRows).toBe(1000)
    expect(fits.method).toBe('zscore')
    expect(fits.byColumn).toHaveLength(1)
  })
})

/** 分布直方图块解析测试组。 */
describe('分布与参考线', () => {
  /** 验证过滤桶高度中的非数值项。 */
  it('桶高里读不出来的那几个丢掉', () => {
    const bins = binsOf({
      by_column: [{ key: 'temp', bins: [1, 'x', 3, null] }],
    })

    expect(bins[0]?.bins).toEqual([1, 3])
  })

  /** 验证丢弃缺少位置的参考线并保留合法参考线意图。 */
  it('没有位置的参考线丢掉，有位置的连意图一起留', () => {
    const bins = binsOf({
      by_column: [
        {
          key: 'temp',
          marks: [
            { label: '缺位置' },
            { at: 3, label: '上界', intent: 'danger' },
          ],
        },
      ],
    })

    expect(bins[0]?.marks).toEqual([{ at: 3, label: '上界', intent: 'danger' }])
  })

  /** 验证参考曲线参数不完整时解析为空值。 */
  it('正态参考曲线缺一个参数就整条不画', () => {
    const columns = binsOf({
      by_column: [
        { key: 'a', curve: { mean: 0.5, sd: 1.5 } },
        { key: 'b', curve: { mean: 0.5 } },
        { key: 'c' },
      ],
    })

    expect(columns[0]?.curve).toEqual({ mean: 0.5, sd: 1.5 })
    expect(columns[1]?.curve).toBeNull()
    expect(columns[2]?.curve).toBeNull()
  })

  /** 验证逐桶丢弃计数解析为数值数组。 */
  it('逐桶的丢弃段读成数组，没有就是空的一份', () => {
    const columns = binsOf({
      by_column: [
        { key: 'a', bins: [3, 2], dropped: [1, 'x'] },
        { key: 'b', bins: [3, 2] },
      ],
    })

    expect(columns[0]?.dropped).toEqual([1])
    expect(columns[1]?.dropped).toEqual([])
  })

  /** 验证缺失轴外统计时返回空值而非零计数。 */
  it('落在轴外的那一撮没有就是 null，不是 0 根', () => {
    expect(binsOf({ by_column: [{ key: 'a' }] })[0]?.offAxis).toBeNull()
    expect(
      binsOf({ by_column: [{ key: 'a', off_axis: { label: '空值' } }] })[0]
        ?.offAxis,
    ).toEqual({ label: '空值', count: 0 })
  })
})

/** 时间轴块解析测试组。 */
describe('时间轴', () => {
  /** 验证实际起止时间正确解析且空字符串视为空值。 */
  it('实际起止读出来，空串当没有', () => {
    const axis = axisOf({
      bucket_ms: 60000,
      tz_offset_minutes: 480,
      actual_since: '2026-08-12T03:00:00Z',
      actual_until: '',
      occupancy: [0.5, 'x'],
      gaps: [{ since: 'a' }],
      segments: [],
    })

    expect(axis.actualSince).toBe('2026-08-12T03:00:00Z')
    expect(axis.actualUntil).toBeNull()
    expect(axis.tzOffsetMinutes).toBe(480)
    expect(axis.occupancy).toEqual([0.5])
    expect(axis.gaps).toHaveLength(1)
  })

  /** 验证缺少桶宽时解析为空值。 */
  it('没有桶宽就是 null——那一步没有按时间聚过', () => {
    expect(axisOf({}).bucketMs).toBeNull()
  })

  /** 验证起止时间均为空串时均解析为空值。 */
  it('起止都是空串时两头都当没有', () => {
    const axis = axisOf({ actual_since: '', actual_until: '' })

    expect(axis.actualSince).toBeNull()
    expect(axis.actualUntil).toBeNull()
  })

  /** 验证起止时间均存在时原样保留。 */
  it('两头都有时原样留着', () => {
    const axis = axisOf({
      actual_since: '2026-08-12T03:00:00Z',
      actual_until: '2026-09-01T00:00:00Z',
    })

    expect(axis.actualUntil).toBe('2026-09-01T00:00:00Z')
  })
})

/** 分项指标块解析测试组。 */
describe('按项的一组数', () => {
  /** 验证无定义分项值保留为空值并读取基线信息。 */
  it('算不出来的项留 null，口径与基线照读', () => {
    const breakdown = breakdownOf({
      label: '置换重要性',
      unit: '',
      score_kind: '',
      baseline: 0.82,
      items: [
        { name: '温度', value: 0.12, spread: 0.01 },
        { name: '湿度', value: null },
      ],
    })

    expect(breakdown.baseline).toBe(0.82)
    expect(breakdown.items[1]).toEqual({
      name: '湿度',
      value: null,
      spread: null,
    })
  })
  /** 验证分项名称支持从 label 字段回退读取。 */
  it('项名写在 label 上时也认得', () => {
    const breakdown = breakdownOf({
      label: '随机森林回归',
      items: [{ key: 'training_rows', label: '训练行数', value: 127 }],
    })

    expect(breakdown.items[0]?.name).toBe('训练行数')
  })
})

/** 模型内部结构块解析测试组。 */
describe('模型内部', () => {
  /** 验证缺省的模型内部字段安全初始化为空。 */
  it('六样各自可缺，缺的那几样是空的不是坏的', () => {
    const structure = structureOf({})

    expect(structure.tree).toBeNull()
    expect(structure.importances).toEqual([])
    expect(structure.loadings).toEqual([])
  })

  /** 验证部分依赖曲线丢弃缺坐标点并过滤非法载荷项。 */
  it('部分依赖曲线里缺坐标的点丢掉', () => {
    const structure = structureOf({
      pdp: [{ key: 'temp', points: [[1, 2], [3], [4, 5]] }],
      loadings: [[0.1, 'x'], 'bad'],
      explained: [0.6, 0.3],
      tree: { depth: 3, nodes: [] },
    })

    expect(structure.pdp[0]?.points).toEqual([
      [1, 2],
      [4, 5],
    ])
    expect(structure.loadings).toEqual([[0.1], []])
    expect(structure.explained).toEqual([0.6, 0.3])
    expect(structure.tree).toEqual({ depth: 3, nodes: [] })
  })
})

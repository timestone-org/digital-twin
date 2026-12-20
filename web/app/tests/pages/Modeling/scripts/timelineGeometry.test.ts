/** @fileoverview 时间带画幅几何计算契约，覆盖退化输入、断档合并、坐标轴刻度、上限裁剪与图例。 */
import { describe, expect, it } from 'vitest'

import type {
  TimelineInput,
  TimelineSegment,
} from '@/pages/Modeling/Canvas/scripts/timelineGeometry'
import { timelineGeometry } from '@/pages/Modeling/Canvas/scripts/timelineGeometry'

const LEFT = 62 // 画幅左边界坐标
const RIGHT = 352 // 画幅右边界坐标

/**
 * 按本地时区构造指定日期时间的毫秒时间戳。
 * @param year 年份
 * @param month 月份（1 至 12）
 * @param day 日期
 * @param hour 小时
 * @param minute 分钟
 */
function at(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
): number {
  return new Date(year, month - 1, day, hour, minute).getTime()
}

/**
 * 构造时间带几何计算的测试输入。
 * @param patch 需要覆盖的输入字段
 */
function ask(patch: Partial<TimelineInput>): TimelineInput {
  return { scale: 'time', rows: [], span: null, ...patch }
}

/**
 * 构造时间带区段对象。
 * @param since 起始位置
 * @param until 结束位置
 * @param label 区段名称
 * @param tone 区段语义色阶
 */
function seg(
  since: number,
  until: number,
  label = '有数据',
  tone: TimelineSegment['tone'] = 'primary',
): TimelineSegment {
  return { since, until, label, tone }
}

/** 验证时间带在空数据、零宽区段与异常值下的退化处理。 */
describe('时间带：退化', () => {
  /** 验证空行集合返回空白状态。 */
  it('一行都没有时说清是空的，不画一张空框', () => {
    const view = timelineGeometry(ask({ rows: [] }))

    expect(view.isBlank).toBe(true)
    expect(view.rows).toHaveLength(0)
  })

  /** 验证有行无段且未指定区间时返回空白状态。 */
  it('有行但一段都没有、又没给请求区间时同样算空', () => {
    const view = timelineGeometry(
      ask({ rows: [{ name: '实际', segments: [] }] }),
    )

    expect(view.isBlank).toBe(true)
  })

  /** 验证提供请求区间时无数据行渲染为整段断档并给出说明。 */
  it('给了请求区间就照画，整行都是断档也是一条结论', () => {
    const since = at(2026, 1, 1)
    const until = at(2026, 1, 2)
    const view = timelineGeometry(
      ask({
        rows: [{ name: '实际', segments: [], showGaps: true }],
        span: { low: since, high: until },
      }),
    )

    expect(view.isBlank).toBe(false)
    expect(view.rows[0]?.gaps).toHaveLength(1)
    expect(view.rows[0]?.gaps[0]?.width).toBe(RIGHT - LEFT)
    expect(view.notes).toContain('实际：整段一行数据都没有')
  })

  /** 验证起止相同的瞬时区段保留最小可见宽度。 */
  it('起止相同的一段也要看得见，宽度不许压到 0', () => {
    const stamp = at(2026, 3, 1, 8)
    const view = timelineGeometry(
      ask({ rows: [{ name: '一瞬', segments: [seg(stamp, stamp)] }] }),
    )

    expect(view.rows[0]?.bars[0]?.width).toBeGreaterThanOrEqual(1)
    expect(view.summary).toContain('2026-03-01 07:59 ~ 2026-03-01 08:00')
  })

  /** 验证起止倒置的区段自动纠正为正宽度。 */
  it('起止颠倒的一段自己摆正，不画负宽度的条', () => {
    const view = timelineGeometry(
      ask({
        rows: [
          { name: '倒着写', segments: [seg(at(2026, 1, 2), at(2026, 1, 1))] },
        ],
      }),
    )

    expect(view.rows[0]?.bars[0]?.left).toBe(LEFT)
    expect(view.rows[0]?.bars[0]?.width).toBe(RIGHT - LEFT)
  })

  /** 验证起止含非有限值的区段被剔除。 */
  it('非有限的起止直接丢掉，不让整条轴变 NaN', () => {
    const view = timelineGeometry(
      ask({
        rows: [
          {
            name: '有脏数据',
            segments: [
              seg(Number.NaN, at(2026, 1, 2)),
              seg(at(2026, 1, 3), at(2026, 1, 4)),
            ],
          },
        ],
      }),
    )

    expect(view.rows[0]?.bars).toHaveLength(1)
    expect(view.summary).not.toContain('NaN')
  })

  /** 验证请求区间含非有限值时忽略该区间并回退数据范围。 */
  it('请求区间里混进非有限值时按没给它算，轴仍由段自己定', () => {
    const view = timelineGeometry(
      ask({
        rows: [
          {
            name: '实际',
            segments: [seg(at(2026, 1, 2), at(2026, 1, 4))],
          },
        ],
        span: { low: Number.NaN, high: at(2026, 1, 4) },
      }),
    )

    expect(view.summary).toBe(
      '轴上 2026-01-02 00:00 ~ 2026-01-04 00:00（本机时区）',
    )
  })
})

/** 验证断档识别与同语义重叠区段合并规则。 */
describe('时间带：断档与重叠', () => {
  /** 验证首尾及段间空隙均识别为断档并计入覆盖率。 */
  it('段与段之间的空隙算成断档，首尾两头也算', () => {
    const view = timelineGeometry(
      ask({
        rows: [
          {
            name: '实际',
            segments: [
              seg(at(2026, 1, 2), at(2026, 1, 3)),
              seg(at(2026, 1, 5), at(2026, 1, 6)),
            ],
            showGaps: true,
          },
        ],
        span: { low: at(2026, 1, 1), high: at(2026, 1, 8) },
      }),
    )

    expect(view.rows[0]?.gaps).toHaveLength(3)
    expect(view.notes[0]).toBe('实际：覆盖 28.6%，3 段断档')
  })

  /** 验证重叠的同语义区段合并显示且不产生负断档。 */
  it('重叠的同语义段先并起来，断档不会算成负数', () => {
    const view = timelineGeometry(
      ask({
        rows: [
          {
            name: '滚动窗口',
            segments: [
              seg(at(2026, 1, 1), at(2026, 1, 4)),
              seg(at(2026, 1, 2), at(2026, 1, 6)),
              seg(at(2026, 1, 5), at(2026, 1, 8)),
            ],
            showGaps: true,
          },
        ],
      }),
    )

    expect(view.rows[0]?.bars).toHaveLength(1)
    expect(view.rows[0]?.bars[0]?.title).toContain('等 3 段')
    expect(view.rows[0]?.gaps).toHaveLength(0)
    expect(view.notes).toContain('滚动窗口：整段都有数据')
  })

  /** 验证相邻但语义不同的区段保持分离渲染。 */
  it('语义不同的两段贴在一起也各画各的，不并成一条', () => {
    const view = timelineGeometry(
      ask({
        rows: [
          {
            name: '切分',
            segments: [
              seg(at(2026, 1, 1), at(2026, 1, 7), '训练段', 'primary'),
              seg(at(2026, 1, 7), at(2026, 1, 9), '测试段', 'secondary'),
            ],
          },
        ],
      }),
    )

    expect(view.rows[0]?.bars.map((bar) => bar.tone)).toEqual([
      'primary',
      'secondary',
    ])
  })

  /** 验证未开启断档检测的行不生成断档区块和说明。 */
  it('没开断档的行不算空隙——切分的两段之间不是断档', () => {
    const view = timelineGeometry(
      ask({
        rows: [
          {
            name: '折 1',
            segments: [seg(at(2026, 1, 1), at(2026, 1, 2))],
          },
        ],
        span: { low: at(2026, 1, 1), high: at(2026, 1, 9) },
      }),
    )

    expect(view.rows[0]?.gaps).toHaveLength(0)
    expect(view.notes).toHaveLength(0)
  })
})

/** 验证请求区间与实际数据区间并排展示与共享量尺规则。 */
describe('时间带：请求区间与实际区间', () => {
  /** 验证实际覆盖短于请求区间时仍按请求范围定轴。 */
  it('实际远短于请求时两条并排画，轴仍按请求的那一头收', () => {
    const asked = { low: at(2026, 1, 1), high: at(2026, 12, 31) }
    const view = timelineGeometry(
      ask({
        rows: [
          {
            name: '请求区间',
            segments: [seg(asked.low, asked.high, '请求', 'requested')],
          },
          {
            name: '实际取到',
            segments: [seg(at(2026, 12, 20), asked.high, '实际')],
            showGaps: true,
          },
        ],
        span: asked,
      }),
    )

    expect(view.rows).toHaveLength(2)
    expect(view.rows[0]?.bars[0]?.width).toBe(RIGHT - LEFT)
    expect(view.rows[1]?.bars[0]?.width).toBeLessThan((RIGHT - LEFT) / 5)
    expect(view.notes[0]).toContain('实际取到：覆盖 3')
    expect(view.notes[0]).toContain('1 段断档')
  })

  /** 验证多行共用统一横轴起点和比例尺。 */
  it('所有行共用一把尺子，第二行的起点不会被拉到最左边', () => {
    const view = timelineGeometry(
      ask({
        rows: [
          { name: '训练', segments: [seg(at(2026, 1, 1), at(2026, 1, 5))] },
          { name: '测试', segments: [seg(at(2026, 1, 5), at(2026, 1, 9))] },
        ],
      }),
    )

    expect(view.rows[0]?.bars[0]?.left).toBe(LEFT)
    expect(view.rows[1]?.bars[0]?.left).toBe((LEFT + RIGHT) / 2)
  })
})

/** 验证时间轴与行序轴的刻度步长与标签格式。 */
describe('时间带：轴与标签', () => {
  /** 验证时间摘要使用本地时区并明确标注。 */
  it('时刻按本机时区写，结论那行把这件事明说', () => {
    const view = timelineGeometry(
      ask({
        rows: [
          { name: '实际', segments: [seg(at(2026, 5, 1), at(2026, 5, 2))] },
        ],
      }),
    )

    expect(view.summary).toBe(
      '轴上 2026-05-01 00:00 ~ 2026-05-02 00:00（本机时区）',
    )
  })

  /** 验证小时级跨度的刻度标签精确到时分。 */
  it('跨度只有几小时时刻度写到时分', () => {
    const view = timelineGeometry(
      ask({
        rows: [
          {
            name: '实际',
            segments: [seg(at(2026, 5, 1, 8), at(2026, 5, 1, 12))],
          },
        ],
      }),
    )

    expect(view.xTicks.map((tick) => tick.text)).toContain('09:00')
  })

  /** 验证半天步长刻度对齐本地时区整点。 */
  it('半天一档的刻度落在本机时区的整点上，不是 UTC 的整点', () => {
    const view = timelineGeometry(
      ask({
        rows: [
          { name: '实际', segments: [seg(at(2026, 5, 1), at(2026, 5, 3))] },
        ],
      }),
    )

    expect(view.xTicks.length).toBeGreaterThan(2)
    for (const tick of view.xTicks) {
      expect(['00:00', '12:00']).toContain(tick.text.slice(-5))
    }
  })

  /** 验证跨年范围的日期刻度包含年份前缀。 */
  it('跨年时日期刻度补上年份，两个 01-01 不会撞在一起', () => {
    const view = timelineGeometry(
      ask({
        rows: [
          {
            name: '实际',
            segments: [seg(at(2025, 12, 1), at(2026, 1, 20))],
          },
        ],
      }),
    )

    expect(view.xTicks.every((tick) => tick.text.length === 10)).toBe(true)
    expect(view.summary).toContain('2025-12-01')
    expect(view.summary).toContain('2026-01-20')
  })

  /** 验证超过一年的跨度刻度仅显示年月。 */
  it('跨度上到一年多时刻度只写到月', () => {
    const view = timelineGeometry(
      ask({
        rows: [
          { name: '实际', segments: [seg(at(2024, 1, 1), at(2026, 6, 1))] },
        ],
      }),
    )

    expect(view.xTicks.every((tick) => tick.text.length === 7)).toBe(true)
  })

  /** 验证超长跨度自动增大步长以限制刻度数量。 */
  it('跨度超出步长梯子时一路翻倍，刻度不会排出几十根', () => {
    const view = timelineGeometry(
      ask({
        rows: [
          { name: '实际', segments: [seg(at(2015, 1, 1), at(2026, 1, 1))] },
        ],
      }),
    )

    expect(view.xTicks.length).toBeLessThanOrEqual(5)
    expect(view.xTicks.every((tick) => tick.text.length === 7)).toBe(true)
  })

  /** 验证无整分刻度落入区间时保留起点标签。 */
  it('整分刻度一根都排不下时给起点本身，不给一条没有字的轴', () => {
    const stamp = at(2026, 5, 1, 8, 30) + 10_000
    const view = timelineGeometry(
      ask({
        rows: [{ name: '一瞬', segments: [seg(stamp, stamp + 20_000)] }],
      }),
    )

    expect(view.xTicks).toHaveLength(1)
    expect(view.xTicks[0]?.text).toBe('08:30')
  })

  /** 验证瞬时区段仍输出至少一个刻度标签。 */
  it('起止相同的瞬时段照样排得出一根刻度', () => {
    const stamp = at(2026, 5, 1, 8, 30)
    const view = timelineGeometry(
      ask({ rows: [{ name: '一瞬', segments: [seg(stamp, stamp)] }] }),
    )

    expect(view.xTicks.length).toBeGreaterThan(0)
  })

  /** 验证行序轴使用行号格式生成摘要与刻度。 */
  it('行序轴按行号写，不写成时刻', () => {
    const view = timelineGeometry(
      ask({
        scale: 'index',
        rows: [
          {
            name: '折 1',
            segments: [
              seg(0, 800, '训练段'),
              seg(800, 1000, '测试段', 'secondary'),
            ],
          },
        ],
      }),
    )

    expect(view.summary).toBe('轴上 第 0 行 ~ 第 1,000 行')
    expect(view.rows[0]?.bars[1]?.title).toBe('测试段：第 800 行 ~ 第 1,000 行')
    expect(view.xTicks.map((tick) => tick.text)).toContain('500')
  })
})

/** 验证段数与行数超过上限时的截断与提示策略。 */
describe('时间带：上限', () => {
  /** 验证段数超限时保留最长区段并保留说明提示。 */
  it('段太多时留最长的那些，两端仍在轴上并把这件事写出来', () => {
    const segments = Array.from({ length: 260 }, (_, index) =>
      seg(
        at(2026, 1, 1) + index * 4 * 3_600_000,
        at(2026, 1, 1) +
          index * 4 * 3_600_000 +
          (index === 259 ? 3_600_000 : 60_000),
      ),
    )
    const view = timelineGeometry(
      ask({ rows: [{ name: '占用', segments, showGaps: true }] }),
    )

    expect(view.rows[0]?.bars).toHaveLength(200)
    expect(view.notes.some((note) => note.includes('段太多'))).toBe(true)
    expect(view.rows[0]?.bars[199]?.title).toContain('2026-02-13')
  })

  /** 验证行数超限时截断渲染并提示剩余数量。 */
  it('行太多时只画前几行，剩下的照实说', () => {
    const rows = Array.from({ length: 30 }, (_, index) => ({
      name: `折 ${index}`,
      segments: [seg(index * 10, index * 10 + 5)],
    }))
    const view = timelineGeometry(ask({ scale: 'index', rows }))

    expect(view.rows).toHaveLength(24)
    expect(view.notes).toContain('还有 6 行没有画出来')
  })
})

/** 验证图例筛选与长行名截断提示行为。 */
describe('时间带：图例', () => {
  /** 验证图例仅展示实际出现的区段语义分类。 */
  it('图例只列这份数据里真出现过的那几档', () => {
    const view = timelineGeometry(
      ask({
        rows: [
          {
            name: '切分',
            segments: [
              seg(at(2026, 1, 1), at(2026, 1, 7), '训练段', 'primary'),
              seg(at(2026, 1, 7), at(2026, 1, 9), '测试段', 'shuffled'),
            ],
            showGaps: true,
          },
        ],
      }),
    )

    expect(view.legend.map((item) => item.text)).toEqual(['训练段', '测试段'])
    expect(view.legend.map((item) => item.tone)).toEqual([
      'primary',
      'shuffled',
    ])
  })

  /** 验证过长行名截断展示并保留完整名称。 */
  it('长名字截断但整名留在 tooltip 里', () => {
    const view = timelineGeometry(
      ask({
        rows: [
          {
            name: '一个特别长的行名字',
            segments: [seg(at(2026, 1, 1), at(2026, 1, 2))],
          },
        ],
      }),
    )

    expect(view.rows[0]?.name).toBe('一个特别长的行…')
    expect(view.rows[0]?.fullName).toBe('一个特别长的行名字')
  })
})

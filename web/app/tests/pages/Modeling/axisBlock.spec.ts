/**
 * @fileoverview 时间轴与区段报告块的展示契约测试，覆盖数据覆盖与断档、
 * 切分时段关系、交叉验证折布局、窗口示意及各类退化分支。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import AxisBlock from '@/pages/Modeling/Canvas/components/AxisBlock.vue'
import type { ReportBlock } from '@/pages/Modeling/Canvas/scripts/reportBlocks'

/**
 * 构造时间轴类型报告块。
 * @param payload 报告块载荷
 * @param title 报告块标题
 */
function blockOf(
  payload: Record<string, unknown>,
  title = '时间覆盖',
): ReportBlock {
  return {
    kind: 'axis',
    zone: 'charts',
    port: 'frame',
    title,
    tier: 2,
    isPrimary: null,
    payload,
  }
}

/**
 * 构造本地时区指定日期时刻的毫秒时间戳。
 * @param year 年份
 * @param month 月份（从 1 开始）
 * @param day 日期
 * @param hour 小时
 */
function at(year: number, month: number, day: number, hour = 0): number {
  return new Date(year, month - 1, day, hour).getTime()
}

/**
 * 将毫秒时间戳格式化为 UTC RFC3339 文本。
 * @param ms 毫秒时间戳
 */
function moment(ms: number): string {
  return new Date(ms).toISOString()
}

const HOUR = 3_600_000 // 单小时毫秒数

// 取数步骤时间覆盖样例
const SOURCE = blockOf({
  bucket_ms: null,
  tz_offset_minutes: 480,
  actual_since: moment(at(2026, 8, 12)),
  actual_until: moment(at(2026, 9, 1)),
  occupancy: [1, 0.5, 0.5, 1],
  gaps: [],
  segments: [
    {
      since: at(2026, 1, 1),
      until: at(2026, 9, 1),
      label: '请求区间',
      tone: 'requested',
    },
  ],
})

// 重采样步骤桶占用与断档样例
const RESAMPLE = blockOf(
  {
    bucket_ms: 900_000,
    tz_offset_minutes: 480,
    actual_since: moment(at(2026, 1, 1)),
    actual_until: moment(at(2026, 1, 5)),
    occupancy: [1, 1, 0, 1],
    gaps: [{ since: at(2026, 1, 2), until: at(2026, 1, 3), missing: 96 }],
    segments: [],
  },
  '桶占用与断档',
)

/**
 * 构造数据集切分两段时间跨度的报告块。
 * @param tone 切分区段语义类型
 * @param testSince 测试集起始毫秒时间戳
 */
function splitOf(tone: string, testSince: number): ReportBlock {
  return blockOf(
    {
      bucket_ms: null,
      tz_offset_minutes: 480,
      actual_since: moment(at(2026, 8, 5, 8)),
      actual_until: moment(at(2026, 8, 5, 17)),
      occupancy: [1, 1],
      gaps: [],
      segments: [
        {
          label: '训练集',
          tone: tone === 'shuffled' ? 'shuffled' : 'primary',
          since: at(2026, 8, 5, 8),
          until: at(2026, 8, 5, 14),
          since_text: moment(at(2026, 8, 5, 8)),
          until_text: moment(at(2026, 8, 5, 14)),
          rows: 7,
        },
        {
          label: '测试集',
          tone: tone === 'shuffled' ? 'shuffled' : 'secondary',
          since: testSince,
          until: at(2026, 8, 5, 17),
          since_text: moment(testSince),
          until_text: moment(at(2026, 8, 5, 17)),
          rows: 3,
        },
      ],
    },
    '两段的时间跨度',
  )
}

/**
 * 构造交叉验证折布局报告块。
 * @param count 折数量
 * @param leaking 是否让测试段与训练段重叠
 */
function foldsOf(count: number, leaking = false): ReportBlock {
  return blockOf(
    {
      bucket_ms: null,
      tz_offset_minutes: 0,
      actual_since: null,
      actual_until: null,
      occupancy: [],
      gaps: [],
      segments: Array.from({ length: count }, (_, seat) => ({
        name: `第 ${seat + 1} 折`,
        since: 0,
        until: (seat + 1) * 10,
        test_since: leaking ? 0 : (seat + 1) * 10,
        test_until: (seat + 2) * 10,
        train_rows: (seat + 1) * 10,
        test_rows: 10,
      })),
      is_primary: false,
    },
    '折布局',
  )
}

// 滞后特征窗口示意样例
const LAG = blockOf(
  {
    bucket_ms: null,
    tz_offset_minutes: 0,
    actual_since: null,
    actual_until: null,
    occupancy: [],
    gaps: [],
    segments: [
      { label: '当前行', tone: 'primary', since: 2, until: 3, lag: 0 },
      {
        label: '滞后 1 期取的那一行',
        tone: 'secondary',
        since: 1,
        until: 2,
        lag: 1,
      },
      {
        label: '滞后 2 期取的那一行',
        tone: 'secondary',
        since: 0,
        until: 1,
        lag: 2,
      },
    ],
    is_primary: true,
    scale: 'index',
  },
  '窗口示意',
)

/**
 * 提取报告块渲染出的事实说明文本列表。
 * @param wrapper 组件包装器
 */
function factsOf(wrapper: ReturnType<typeof mount>): string[] {
  return wrapper.findAll('.dt-ml-axis__fact').map((one) => one.text())
}

/**
 * 提取时间轴各行的完整名称列表。
 * @param wrapper 组件包装器
 */
function namesOf(wrapper: ReturnType<typeof mount>): string[] {
  return wrapper.findAll('.dt-ml-band__name title').map((one) => one.text())
}

/** 取数时间覆盖与请求区间对比测试组。 */
describe('取数的时间覆盖', () => {
  /** 验证实际覆盖与请求区间并排显示并说明实际起点晚于请求的天数。 */
  it('实际覆盖与请求区间并排两行，触顶时看得出实际起点晚了多少', () => {
    const wrapper = mount(AxisBlock, { props: { block: SOURCE } })

    expect(namesOf(wrapper)).toEqual(['实际覆盖', '请求区间'])
    expect(factsOf(wrapper)).toContain(
      '请求时段为 2026-01-01 00:00 至 2026-09-01 00:00，实际开始时间晚于请求开始时间 223 天。',
    )
  })

  /** 验证实际起点未晚于请求时省略滞后提示。 */
  it('实际起点没晚于请求时不多写一句「晚了 0 天」', () => {
    const full = {
      ...SOURCE.payload,
      actual_since: moment(at(2026, 1, 1)),
    }
    const wrapper = mount(AxisBlock, { props: { block: blockOf(full) } })

    expect(factsOf(wrapper)).toContain(
      '请求时段为 2026-01-01 00:00 至 2026-09-01 00:00。',
    )
  })

  /** 验证覆盖时段按本机时区显示并标注来源为 UTC。 */
  it('时刻按本机时区显示，并注明后端给的是 UTC', () => {
    const wrapper = mount(AxisBlock, { props: { block: SOURCE } })

    expect(factsOf(wrapper)).toContain(
      '实际覆盖时段为 2026-08-12 00:00 至 2026-09-01 00:00，已从 UTC 转换为本机时区。',
    )
  })

  /** 验证业务时区独立展示且不与本机时区混淆。 */
  it('业务时区照实印出来，不与本机时区混为一谈', () => {
    const wrapper = mount(AxisBlock, { props: { block: SOURCE } })

    expect(factsOf(wrapper)).toContain('业务时区 UTC+08:00。')
  })

  /** 验证无断档时明确提示并展示平均占用率。 */
  it('没有断档时明说没有，并给出平均占用率', () => {
    const wrapper = mount(AxisBlock, { props: { block: SOURCE } })

    expect(factsOf(wrapper)).toContain('整段没有断档。')
    expect(factsOf(wrapper)).toContain('平均占用率 75%（按中位采集间隔折算）。')
  })

  /** 验证报告块标题原样展示。 */
  it('块的标题照实印出来', () => {
    const wrapper = mount(AxisBlock, { props: { block: SOURCE } })

    expect(wrapper.find('.dt-ml-axis__title').text()).toBe('时间覆盖')
  })
})

/** 重采样时间桶宽度与断档展示测试组。 */
describe('重采样的桶与断档', () => {
  /** 验证桶宽同时展示可读时长与毫秒原值。 */
  it('桶宽换算成人看得懂的说法，毫秒原值一并留着', () => {
    const wrapper = mount(AxisBlock, { props: { block: RESAMPLE } })

    expect(factsOf(wrapper)).toContain(
      '按业务时区 UTC+08:00 划分时间区间，每个区间为 15 分钟（900,000 毫秒）。',
    )
  })

  /** 验证断档从覆盖段中切分并渲染为独立样式。 */
  it('断档从覆盖段里挖掉，画成交叉散列的一段', () => {
    const wrapper = mount(AxisBlock, { props: { block: RESAMPLE } })

    expect(wrapper.findAll('.dt-ml-band__bar--primary')).toHaveLength(2)
    expect(wrapper.findAll('.dt-ml-band__bar--gap')).toHaveLength(1)
  })

  /** 验证事实说明同时列出断档段数与缺失行数。 */
  it('断档的段数与缺的行数一起说清', () => {
    const wrapper = mount(AxisBlock, { props: { block: RESAMPLE } })

    expect(factsOf(wrapper)).toContain('1 段断档，合计缺 96 行。')
  })

  /** 验证断档数达到上限时提示可能存在未展示的断档。 */
  it('断档触到上限时说清可能还有没画出来的', () => {
    const many = {
      ...RESAMPLE.payload,
      gaps: Array.from({ length: 20 }, (_, seat) => ({
        since: at(2026, 1, 2) + seat * HOUR,
        until: at(2026, 1, 2) + seat * HOUR + HOUR / 2,
        missing: 2,
      })),
    }
    const wrapper = mount(AxisBlock, { props: { block: blockOf(many) } })

    expect(wrapper.find('.dt-ml-axis__limit').text()).toBe(
      '已达到断档显示上限（20 段），可能还有其他断档未显示。',
    )
  })
})

/** 区段数量上限提示测试组。 */
describe('区段的上限', () => {
  /** 验证区段数达到上限时提示可能存在未展示的区段。 */
  it('区段触到上限时说清可能还有没画出来的段', () => {
    const many = blockOf({
      bucket_ms: null,
      tz_offset_minutes: 480,
      actual_since: null,
      actual_until: null,
      occupancy: [],
      gaps: [],
      segments: Array.from({ length: 20 }, (_, seat) => ({
        name: `第 ${seat + 1} 折`,
        since: 0,
        until: (seat + 1) * 10,
        test_since: (seat + 1) * 10,
        test_until: (seat + 2) * 10,
      })),
    })
    const wrapper = mount(AxisBlock, { props: { block: many } })

    expect(wrapper.find('.dt-ml-axis__limit').text()).toBe(
      '已达到区段显示上限（20 段），可能还有其他区段未显示。',
    )
  })
})

/** 数据集切分训练段与测试段先后关系测试组。 */
describe('切分两段的先后', () => {
  /** 验证测试段整体晚于训练段时提示并标出起始时刻。 */
  it('测试段整段在训练段之后时明说，并点名最早的那一行', () => {
    const wrapper = mount(AxisBlock, {
      props: { block: splitOf('ordered', at(2026, 8, 5, 15)) },
    })

    expect(factsOf(wrapper)).toContain(
      '测试段全部位于训练段之后，起始时间为 2026-08-05 15:00（本机时区）。',
    )
  })

  /** 验证测试段与训练段重叠时明确提示存在时间重叠。 */
  it('两段重叠时不含糊，直接说重叠', () => {
    const wrapper = mount(AxisBlock, {
      props: { block: splitOf('ordered', at(2026, 8, 5, 10)) },
    })

    expect(factsOf(wrapper)).toContain(
      '测试段与训练段存在时间重叠，测试段起始时间 2026-08-05 10:00 位于训练段内。',
    )
  })

  /** 验证随机打乱切分时明确说明两段时间交错。 */
  it('随机打乱切的两段照实说交错，不假装有先后', () => {
    const wrapper = mount(AxisBlock, {
      props: { block: splitOf('shuffled', at(2026, 8, 5, 9)) },
    })

    expect(factsOf(wrapper)).toContain(
      '两段是随机打乱切出来的，时间上互相交错。',
    )
  })

  /** 验证训练段与测试段位于同一行以便直观判断重叠。 */
  it('两段摆在同一行里，重叠与否一眼看得见', () => {
    const wrapper = mount(AxisBlock, {
      props: { block: splitOf('ordered', at(2026, 8, 5, 15)) },
    })

    expect(namesOf(wrapper)).toEqual(['实际覆盖', '区段'])
  })
})

/** 交叉验证折布局与滞后窗口示意测试组。 */
describe('折布局与窗口示意', () => {
  /** 验证每一折单独占一行并分别渲染训练段与测试段。 */
  it('每折一行，训练段与测试段各一条', () => {
    const wrapper = mount(AxisBlock, { props: { block: foldsOf(4) } })

    expect(namesOf(wrapper)).toEqual([
      '第 1 折',
      '第 2 折',
      '第 3 折',
      '第 4 折',
    ])
    expect(wrapper.findAll('.dt-ml-band__bar--secondary')).toHaveLength(4)
  })

  /** 验证未声明刻度类型时折布局仍按行序而非时间戳显示刻度。 */
  it('折的横轴量的是行序：payload 没带 scale 也不许当成 1970 年的毫秒', () => {
    const wrapper = mount(AxisBlock, { props: { block: foldsOf(4) } })
    const ticks = wrapper
      .findAll('.dt-ml-band__xlabels text')
      .map((one) => one.text())

    expect(ticks.join(' ')).not.toContain('1970')
    expect(ticks).toContain('20')
  })

  /** 验证所有折均为前向切分时明确标注前向链验证。 */
  it('每折都拿之前的行训时说清是前向链', () => {
    const wrapper = mount(AxisBlock, { props: { block: foldsOf(4) } })

    expect(factsOf(wrapper)).toContain(
      '共 4 折，均使用测试段之前的记录训练（前向链验证）。',
    )
  })

  /** 验证存在训练与测试重叠的折时提示评分可能偏高。 */
  it('测试段落进自己的训练段时点破分数偏高', () => {
    const wrapper = mount(AxisBlock, { props: { block: foldsOf(3, true) } })

    expect(factsOf(wrapper)).toContain(
      '共 3 折，部分折的训练时段与测试时段重叠，评分可能偏高。',
    )
  })

  /** 验证窗口示意按行序绘制单行且不展示时区或覆盖说明。 */
  it('窗口示意按行序画一行，不印时区也不印覆盖', () => {
    const wrapper = mount(AxisBlock, { props: { block: LAG } })

    expect(namesOf(wrapper)).toEqual(['窗口'])
    expect(factsOf(wrapper)).toEqual([])
  })
})

/** 时间轴报告块缺失与异常数据退化分支测试组。 */
describe('退化分支', () => {
  /** 验证空载荷时提示未提供时间轴信息且不渲染图形。 */
  it('payload 整个是空的：一项都没有就照实说，不印一个假的 UTC+00:00', () => {
    const wrapper = mount(AxisBlock, { props: { block: blockOf({}) } })

    expect(factsOf(wrapper)).toEqual(['当前步骤未提供时间轴信息。'])
    expect(wrapper.find('svg').exists()).toBe(false)
  })

  /** 验证仅有业务时区和起止时刻时不绘图但保留两条说明文案。 */
  it('只有时区与起止的时区口径块不画带，两句话照旧说全', () => {
    const zoned = blockOf(
      {
        bucket_ms: null,
        tz_offset_minutes: -330,
        actual_since: moment(at(2026, 3, 1)),
        actual_until: moment(at(2026, 3, 2)),
        occupancy: [],
        gaps: [],
        segments: [],
      },
      '时区口径',
    )
    const wrapper = mount(AxisBlock, { props: { block: zoned } })

    expect(wrapper.find('svg').exists()).toBe(false)
    expect(factsOf(wrapper)).toEqual([
      '业务时区 UTC-05:30。',
      '实际覆盖时段为 2026-03-01 00:00 至 2026-03-02 00:00，已从 UTC 转换为本机时区。',
    ])
  })

  /** 验证起止时刻非法时提示缺少实际覆盖时段且不绘图。 */
  it('起止读不出来时照实说没说明，不拿 0 当 1970 年画上去', () => {
    const broken = blockOf({
      bucket_ms: null,
      tz_offset_minutes: 480,
      actual_since: '不是一个时刻',
      actual_until: null,
      occupancy: [0, 0],
      gaps: [],
      segments: [],
    })
    const wrapper = mount(AxisBlock, { props: { block: broken } })

    expect(factsOf(wrapper)).toContain('当前步骤未提供实际数据覆盖时段。')
    expect(wrapper.find('svg').exists()).toBe(false)
  })

  /** 验证占用率全零时如实显示 0%。 */
  it('占用率全零时不谎报覆盖：占用率照实写成 0%', () => {
    const idle = blockOf({
      bucket_ms: null,
      tz_offset_minutes: 480,
      actual_since: moment(at(2026, 3, 1)),
      actual_until: moment(at(2026, 3, 2)),
      occupancy: [0, 0, 0],
      gaps: [],
      segments: [],
    })
    const wrapper = mount(AxisBlock, { props: { block: idle } })

    expect(factsOf(wrapper)).toContain('平均占用率 0%（按中位采集间隔折算）。')
  })

  /** 验证缺少起止的区段会被忽略而不渲染无效图形。 */
  it('段里缺了起止的那一条丢掉，不画成零宽的一根', () => {
    const partial = blockOf({
      bucket_ms: null,
      tz_offset_minutes: 480,
      actual_since: null,
      actual_until: null,
      occupancy: [],
      gaps: [],
      segments: [
        { label: '好的一段', tone: 'primary', since: 0, until: 5 },
        { label: '缺起点', tone: 'primary', until: 9 },
      ],
      scale: 'index',
    })
    const wrapper = mount(AxisBlock, { props: { block: partial } })

    expect(wrapper.findAll('.dt-ml-band__bar--primary')).toHaveLength(1)
  })

  /** 验证单折数据同样正常渲染并提示前向链验证。 */
  it('只有一折时也照画，并按行序说清前向链', () => {
    const wrapper = mount(AxisBlock, { props: { block: foldsOf(1) } })

    expect(wrapper.findAll('.dt-ml-band__name')).toHaveLength(1)
    expect(factsOf(wrapper)).toContain(
      '共 1 折，均使用测试段之前的记录训练（前向链验证）。',
    )
  })

  /** 验证超长折名在轴标签中省略并在提示标题中保留全名。 */
  it('极长的折名收成省略号，全名挂在带上的 title 里', () => {
    const long = '第一折很长很长的名字很长很长的名字'
    const named = blockOf({
      bucket_ms: null,
      tz_offset_minutes: 0,
      occupancy: [],
      gaps: [],
      segments: [
        { name: long, since: 0, until: 10, test_since: 10, test_until: 20 },
      ],
    })
    const wrapper = mount(AxisBlock, { props: { block: named } })

    expect(wrapper.find('.dt-ml-band__name').text()).toContain('…')
    expect(wrapper.find('.dt-ml-band__name title').text()).toBe(long)
  })
})

/** @fileoverview 验证趋势采样间隔选档、自动档上限约束、空桶结转与触顶提示行为。 */
import { describe, expect, it } from 'vitest'

import {
  TREND_BUCKET_AUTO,
  TREND_BUCKET_CAP,
  bucketTruncationHint,
  chooseTrendBucket,
  holdBucketValues,
  resolveTrendBucket,
  trendBucketChoices,
} from '@/features/trend/trendBucket'

const MINUTE = 60_000 // 一分钟毫秒数
const HOUR = 60 * MINUTE // 一小时毫秒数
const DAY = 24 * HOUR // 一天毫秒数

/** 验证自动档位按时间窗口选择采样间隔。 */
describe('自动档按窗口选间隔', () => {
  /** 验证典型时间窗口对应的默认采样间隔。 */
  it.each([
    [HOUR, '30s'],
    [6 * HOUR, '2m'],
    [24 * HOUR, '10m'],
    [7 * DAY, '1h'],
    [30 * DAY, '6h'],
  ])('%i 毫秒的窗口落在 %s 这一档', (windowMs, expected) => {
    expect(chooseTrendBucket(windowMs).value).toBe(expected)
  })

  /** 验证所有窗口时长选出的分桶数量不超过上限。 */
  it('⚠ 任何窗口选出来的格子数都不许越过后端那个上限', () => {
    for (const windowMs of [
      1000,
      MINUTE,
      HOUR,
      6 * HOUR,
      24 * HOUR,
      7 * DAY,
      30 * DAY,
      365 * DAY,
      3650 * DAY,
    ]) {
      const bucket = chooseTrendBucket(windowMs)
      expect(windowMs / bucket.ms).toBeLessThanOrEqual(TREND_BUCKET_CAP)
    }
  })

  /** 验证自动档选择容量允许范围内的最细间隔。 */
  it('⚠ 也不能一味往粗里选：能装下的最细那一档才是答案', () => {
    expect(chooseTrendBucket(HOUR).value).toBe('30s')
  })

  /** 验证超长窗口自动扩展为按天分桶以控制总桶数。 */
  it('粗到一天都装不下时落到「几天一格」，而不是拿最粗那一档硬上', () => {
    const bucket = chooseTrendBucket(1000 * DAY)
    expect(bucket.value).toMatch(/^\d+d$/)
    expect((1000 * DAY) / bucket.ms).toBeLessThanOrEqual(TREND_BUCKET_CAP)
  })

  /** 验证零长度或负长度窗口仍返回有效正间隔。 */
  it('零长与负长窗口也给得出一档，不是 NaN', () => {
    expect(chooseTrendBucket(0).ms).toBeGreaterThan(0)
    expect(chooseTrendBucket(-1).ms).toBeGreaterThan(0)
  })

  /** 验证采样间隔字符串符合后端参数格式约束。 */
  it('间隔的写法落在后端那条正则的形状里', () => {
    for (const windowMs of [1000, HOUR, 30 * DAY, 5000 * DAY]) {
      expect(chooseTrendBucket(windowMs).value).toMatch(/^\d{1,4}[smhd]$/)
    }
  })
})

/** 验证手动选择采样间隔与自动回落规则。 */
describe('界面上手选的那一档', () => {
  /** 验证符合窗口约束的手选间隔直接生效。 */
  it('选得动的原样用', () => {
    expect(resolveTrendBucket(6 * HOUR, '30m').ms).toBe(30 * MINUTE)
  })

  /** 验证自动档随当前时间窗口计算对应间隔。 */
  it('自动档跟着窗口走', () => {
    expect(resolveTrendBucket(6 * HOUR, TREND_BUCKET_AUTO).value).toBe('2m')
  })

  /** 验证过细的手选间隔自动回落到安全档位。 */
  it('⚠ 细到会问超上限的一律回落自动档，不硬喂给接口换一条半截曲线', () => {
    expect(resolveTrendBucket(30 * DAY, '1s').value).toBe('6h')
  })

  /** 验证无法识别的间隔值自动回落到自动档。 */
  it('认不出来的取值也回落自动档，而不是换回一个 422', () => {
    expect(resolveTrendBucket(6 * HOUR, '一炷香').value).toBe('2m')
  })
})

/** 验证间隔选项列表的展示文案与可用状态。 */
describe('档位清单', () => {
  /** 验证自动档位于首位并显示当前解析后的间隔。 */
  it('自动档排头，标签里写明它这次落在哪一档', () => {
    const [first] = trendBucketChoices(24 * HOUR)
    expect(first?.value).toBe(TREND_BUCKET_AUTO)
    expect(first?.label).toContain('10 分钟')
  })

  /** 验证超过桶数上限的档位仍保留在列表中并标记禁用。 */
  it('⚠ 够不着的那几档照样列出来，只是标成点不动', () => {
    const choices = trendBucketChoices(30 * DAY)
    expect(choices.find((one) => one.value === '1s')?.isTooFine).toBe(true)
    expect(choices.find((one) => one.value === '6h')?.isTooFine).toBe(false)
  })

  /** 验证缩短时间窗口后原本过细的档位恢复可选。 */
  it('窗口一缩，原来点不动的那几档就选得上了', () => {
    const wide = trendBucketChoices(24 * HOUR)
    const narrow = trendBucketChoices(10 * MINUTE)
    expect(wide.find((one) => one.value === '5s')?.isTooFine).toBe(true)
    expect(narrow.find((one) => one.value === '5s')?.isTooFine).toBe(false)
  })
})

/** 验证采样空桶的前向保持与断档标记规则。 */
describe('空格怎么补', () => {
  /**
   * 构造指定分钟偏移处的采样点。
   * @param minute 相对起点的分钟数。
   * @param v 采样数值。
   */
  const at = (minute: number, v: number) => ({ t: minute * MINUTE, v })

  /**
   * 构造空桶保持参数配置。
   * @param over 需要覆盖的配置字段。
   */
  function window(
    over: Partial<Parameters<typeof holdBucketValues>[1]> = {},
  ): Parameters<typeof holdBucketValues>[1] {
    return { bucketMs: MINUTE, holdMs: 5 * MINUTE, toMs: 0, ...over }
  }

  /** 验证保持时长内的空桶沿用上一有效读数。 */
  it('⚠ 空掉的格保持上一个读数：订阅模式下「没有新读数」就是「值没变」', () => {
    const found = holdBucketValues(
      [at(0, 1), at(3, 2)],
      window({ toMs: 3 * MINUTE }),
    )
    expect(found.map((one) => one.v)).toEqual([1, 1, 1, 2])
    expect(found.map((one) => one.t)).toEqual([
      0,
      MINUTE,
      2 * MINUTE,
      3 * MINUTE,
    ])
  })

  /** 验证超过保持时长仍无读数时插入空值断档。 */
  it('⚠ 超过归档心跳还没有读数才画断档，否则「采集断了」再也看不出来', () => {
    const found = holdBucketValues(
      [at(0, 1), at(10, 2)],
      window({ toMs: 10 * MINUTE }),
    )
    expect(found.map((one) => one.v)).toEqual([1, 1, 1, 1, 1, 1, null, 2])
  })

  /** 验证相邻采样桶之间不插入额外数据点。 */
  it('挨着的格之间什么都不插', () => {
    const found = holdBucketValues(
      [at(0, 1), at(1, 2)],
      window({ toMs: MINUTE }),
    )
    expect(found).toHaveLength(2)
  })

  /** 验证序列末尾按保持规则补点但不追加多余断档。 */
  it('末尾那一段也照同一条规则结转，但不再多插一个断档点', () => {
    const found = holdBucketValues([at(0, 1)], window({ toMs: 30 * MINUTE }))
    expect(found.map((one) => one.v)).toEqual([1, 1, 1, 1, 1, 1])
    expect(found.at(-1)?.t).toBe(5 * MINUTE)
  })

  /** 验证保持时长为零时不沿用旧值并直接标出断档。 */
  it('⚠ 心跳为 0 即完全不结转——台账列走的就是这一档（D3）', () => {
    const found = holdBucketValues(
      [at(0, 1), at(3, 2)],
      window({ holdMs: 0, toMs: 3 * MINUTE }),
    )
    expect(found.map((one) => one.v)).toEqual([1, null, 2])
  })

  /** 验证保持时长短于单桶时仍至少结转一个桶。 */
  it('心跳比一格还短时至少结转一格，不至于每一格都断', () => {
    const found = holdBucketValues(
      [at(0, 1), at(5, 2)],
      window({ holdMs: 1000, toMs: 5 * MINUTE }),
    )
    expect(found.map((one) => one.v)).toEqual([1, 1, null, 2])
  })

  /** 验证空采样序列保持原样返回。 */
  it('空序列原样回来', () => {
    expect(holdBucketValues([], window())).toEqual([])
  })
})

/** 验证触顶截断提示文案。 */
describe('触顶那一句', () => {
  /** 验证截断提示明确缺失的是后续数据与当前采样粒度。 */
  it('说清缺的是更晚那一段，也说清用的是多粗的格子', () => {
    const hint = bucketTruncationHint(chooseTrendBucket(24 * HOUR))
    expect(hint).toContain('10 分钟')
    expect(hint).toContain('后续记录')
    expect(hint).not.toContain('更早')
  })
})

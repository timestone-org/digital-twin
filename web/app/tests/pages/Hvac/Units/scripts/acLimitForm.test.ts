/**
 * @fileoverview 达标范围表单的精确小数比较、行构建、校验、载荷转换与常识提醒测试。
 */
import { describe, expect, it } from 'vitest'
import type { AcDataset, AcMetric, AcMetricLimit } from '@dt/contracts'

import {
  buildLimitRows,
  compareDecimal,
  implausibleWarnings,
  toLimitPayload,
  validateRows,
} from '@/pages/Hvac/Units/scripts/acLimitForm'
import type { LimitRow } from '@/pages/Hvac/Units/scripts/acLimitForm'

/**
 * 构造测试用的指标定义。
 * @param over 需要覆盖的指标字段
 */
function metric(over: Partial<AcMetric> & { key: string }): AcMetric {
  return {
    name: over.key,
    unit: '℃',
    group: 'temperature',
    is_limitable: false,
    is_charted_by_default: false,
    ...over,
  }
}

/**
 * 构造测试用的数据集定义。
 * @param key 数据集键名
 * @param metrics 数据集包含的指标列表
 */
function dataset(key: string, metrics: AcMetric[]): AcDataset {
  return { key, name: key, description: '', metrics }
}

/**
 * 构造测试用的达标范围表单行。
 * @param over 需要覆盖的行字段
 */
function row(over: Partial<LimitRow> = {}): LimitRow {
  return {
    metric: 'workshop_temp_avg',
    name: '车间温度平均值',
    unit: '℃',
    group: 'temperature',
    lower: '',
    upper: '',
    ...over,
  }
}

/** 精确十进制大小比较测试。 */
describe('compareDecimal', () => {
  /** 验证不同格式十进制数的大小比较结果。 */
  it.each([
    ['20.15', '20.15', 0],
    ['20.15', '20.2', -1],
    ['20.2', '20.15', 1],
    ['100', '99', 1],
    ['9', '100', -1],
    ['20.5', '20.45', 1],
    ['-1', '1', -1],
    ['1', '-1', 1],
    ['-2', '-1', -1],
    ['-1', '-2', 1],
    ['007', '7', 0],
    ['20', '20.0', 0],
    ['20.10', '20.1', 0],
  ])('%s 与 %s 比得出 %i', (left, right, expected) => {
    expect(compareDecimal(left, right)).toBe(expected)
  })

  /** 验证负零与零判定相等。 */
  it('负零与零一样大，不会把 -0 判成更小', () => {
    expect(compareDecimal('-0', '0')).toBe(0)
    expect(compareDecimal('-0.0', '0')).toBe(0)
  })

  /** 验证超出双精度位数的十进制数仍可准确比较。 */
  it('位数超出双精度也比得准——这正是不走 Number 的理由', () => {
    const left = '1.00000000000000001'
    const right = '1.00000000000000002'
    expect(Number(left) === Number(right)).toBe(true)
    expect(compareDecimal(left, right)).toBe(-1)
  })
})

/** 达标范围表单行构建测试。 */
describe('buildLimitRows', () => {
  const catalog = [
    dataset('raw_minute', [
      metric({
        key: 'workshop_temp_avg',
        name: '车间温度',
        is_limitable: true,
      }),
      metric({ key: 'fresh_air_temp', name: '新风温度' }),
      metric({
        key: 'workshop_humidity_avg',
        name: '车间湿度',
        unit: '%',
        is_limitable: true,
      }),
    ]),
  ]

  /** 验证仅收集允许配置限值的指标。 */
  it('只收 is_limitable 的指标，不在前端写死是哪两个', () => {
    expect(buildLimitRows(catalog, []).map((item) => item.metric)).toEqual([
      'workshop_temp_avg',
      'workshop_humidity_avg',
    ])
  })

  /** 验证回显已有取值并保留指标量纲。 */
  it('铺上已有取值，并带出量纲供界面显示', () => {
    const existing: AcMetricLimit[] = [
      { metric: 'workshop_temp_avg', lower_limit: '20.15', upper_limit: '24' },
    ]
    const [first, second] = buildLimitRows(catalog, existing)
    expect(first).toEqual({
      metric: 'workshop_temp_avg',
      name: '车间温度',
      unit: '℃',
      group: 'temperature',
      lower: '20.15',
      upper: '24',
    })
    expect(second?.unit).toBe('%')
  })

  /** 验证空值限值映射为空字符串而非零。 */
  it('后端给 null 的一侧铺成空串，不是 0', () => {
    const existing: AcMetricLimit[] = [
      { metric: 'workshop_temp_avg', lower_limit: null, upper_limit: '24' },
    ]
    expect(buildLimitRows(catalog, existing)[0]?.lower).toBe('')
  })

  /** 验证跨数据集收集指标时按指标键去重。 */
  it('跨数据集去重收集——达标范围按指标存，与数据集无关', () => {
    const shared = metric({ key: 'workshop_temp_avg', is_limitable: true })
    const rows = buildLimitRows(
      [
        dataset('raw_minute', [shared]),
        dataset('hourly', [
          shared,
          metric({ key: 'other', is_limitable: true }),
        ]),
      ],
      [],
    )
    expect(rows.map((item) => item.metric)).toEqual([
      'workshop_temp_avg',
      'other',
    ])
  })

  /** 验证无可配置指标时返回空列表。 */
  it('没有可配指标时给空数组', () => {
    expect(buildLimitRows([dataset('raw_minute', [])], [])).toEqual([])
  })
})

/** 达标范围表单行校验测试。 */
describe('validateRows', () => {
  /** 验证上下限同时留空通过校验。 */
  it('两侧都留空是合法的——那表示上下都不限制', () => {
    expect(validateRows([row()])).toBeNull()
  })

  /** 验证仅填写单侧限值通过校验。 */
  it('只填一侧也合法', () => {
    expect(validateRows([row({ lower: '20' })])).toBeNull()
  })

  /** 验证上下限相等通过校验。 */
  it('上下限相等放行', () => {
    expect(validateRows([row({ lower: '20', upper: '20' })])).toBeNull()
  })

  /** 验证下限大于上限时返回含指标名的错误提示。 */
  it('下限大于上限时说清是哪个指标', () => {
    const found = validateRows([row({ lower: '25', upper: '24' })])
    expect(found).toContain('车间温度平均值')
    expect(found).toContain('下限不能大于上限')
  })

  /** 验证非十进制字面量会被拦截而空字符串放行。 */
  it.each(['abc', '1e3', '1,000', '２０', '20.', ''])(
    '不是十进制字面量（%s）就拦下',
    (text) => {
      const found = validateRows([row({ lower: text })])
      expect(found === null).toBe(text === '')
    },
  )

  /** 验证负数范围通过校验。 */
  it('负数是合法取值', () => {
    expect(validateRows([row({ lower: '-10.5', upper: '-1' })])).toBeNull()
  })

  /** 验证多行存在错误时返回首条不合格项。 */
  it('多行时报第一条不合格的', () => {
    const found = validateRows([
      row(),
      row({ metric: 'h', name: '车间湿度', lower: '80', upper: '60' }),
    ])
    expect(found).toContain('车间湿度')
  })
})

/** 达标范围提交载荷转换测试。 */
describe('toLimitPayload', () => {
  /** 验证留空的一侧转换为 null。 */
  it('留空的一侧送 null，不是 0 也不是空串', () => {
    expect(toLimitPayload([row({ upper: '24' })])).toEqual([
      { metric: 'workshop_temp_avg', lower_limit: null, upper_limit: '24' },
    ])
  })

  /** 验证两侧清空的指标仍保留在提交载荷中。 */
  it('两侧都清空的指标仍要出现在载荷里，由后端删掉它', () => {
    expect(toLimitPayload([row()])).toEqual([
      { metric: 'workshop_temp_avg', lower_limit: null, upper_limit: null },
    ])
  })

  /** 验证限值去除空白后保持精确字符串形态。 */
  it('取值原样是字符串，不做数字化', () => {
    const [first] = toLimitPayload([row({ lower: ' 20.150 ' })])
    expect(first?.lower_limit).toBe('20.150')
  })
})

/** 达标范围常识异常提醒测试。 */
describe('implausibleWarnings', () => {
  /**
   * 构造温度指标表单行。
   * @param lower 温度下限文本
   * @param upper 温度上限文本
   */
  const temp = (lower: string, upper: string): LimitRow =>
    row({
      name: '车间温度平均值',
      group: 'temperature',
      unit: '℃',
      lower,
      upper,
    })
  /**
   * 构造湿度指标表单行。
   * @param lower 湿度下限文本
   * @param upper 湿度上限文本
   */
  const humidity = (lower: string, upper: string): LimitRow =>
    row({
      metric: 'workshop_humidity_avg',
      name: '车间湿度平均值',
      group: 'humidity',
      unit: '%',
      lower,
      upper,
    })

  /** 验证温湿度范围填反时生成提醒。 */
  it('现场那次填反：温 23~53 / 湿 27~63 必须出提醒', () => {
    const found = implausibleWarnings([temp('23', '53'), humidity('27', '63')])
    expect(found).not.toHaveLength(0)
    expect(found.join(' ')).toContain('车间温度平均值')
    expect(found.join(' ')).toContain('填反')
  })

  /** 验证常规温湿度范围不生成提醒。 */
  it('填对的那份一句提醒都不出：温 23~27 / 湿 53~63', () => {
    expect(
      implausibleWarnings([temp('23', '27'), humidity('53', '63')]),
    ).toEqual([])
  })

  /** 验证填反数据可通过有序性校验但触发常识提醒。 */
  it('⚠ 上下限校验对这种填反完全无能为力——两对各自都是有序的', () => {
    const transposed = [temp('23', '53'), humidity('27', '63')]
    expect(validateRows(transposed)).toBeNull()
    expect(implausibleWarnings(transposed)).not.toHaveLength(0)
  })

  /** 验证温度高于常识上界时生成提醒。 */
  it('温度高过常识上界要说一声', () => {
    expect(implausibleWarnings([temp('', '53')])[0]).toContain('上限 53℃')
  })

  /** 验证湿度低于常识下界时生成提醒。 */
  it('湿度低过常识下界同样要说一声', () => {
    expect(implausibleWarnings([humidity('27', '')])[0]).toContain('下限 27%')
  })

  /** 验证留空的一侧不触发常识提醒。 */
  it('留空的一侧不参与判断——空是不限制，不是 0', () => {
    expect(implausibleWarnings([temp('', '')])).toEqual([])
  })

  /** 验证未输完的中间态文本不触发常识提醒。 */
  it('还没输完的半截取值不判，免得边打字边报警', () => {
    expect(implausibleWarnings([temp('2', '-')])).toEqual([])
  })

  /** 验证无常识区间的指标分组不生成提醒。 */
  it('没有常识区间的分组不判，比如频率', () => {
    const fan = row({
      group: 'frequency',
      unit: 'Hz',
      lower: '0',
      upper: '999',
    })
    expect(implausibleWarnings([fan])).toEqual([])
  })

  /** 验证零下温度取值不会触发异常提醒。 */
  it('零下的温度是合理取值，不该被当成异常', () => {
    expect(implausibleWarnings([temp('-10', '5')])).toEqual([])
  })
})

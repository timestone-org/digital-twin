/** @fileoverview 验证节点摘要文案生成、时刻写法识别以及表单默认值与必填校验。 */
import { describe, expect, it } from 'vitest'

import type { FormField } from '@/pages/Modeling/Canvas/scripts/schemaForm'
import {
  isDefault,
  missingHint,
} from '@/pages/Modeling/Canvas/scripts/schemaForm'
import {
  headlineFromPayload,
  headlineOf,
} from '@/pages/Modeling/Canvas/scripts/nodeHeadline'
import {
  RELATIVE_PRESETS,
  isRelative,
  modeOf,
  seedFor,
} from '@/pages/Modeling/Canvas/scripts/moment'

/**
 * 构造测试用表单字段描述对象。
 * @param over 需要覆盖的字段属性
 */
function field(over: Partial<FormField> = {}): FormField {
  return {
    key: 'k',
    label: '标签',
    hint: '',
    widget: 'text',
    isRequired: false,
    options: [],
    min: null,
    max: null,
    fallback: undefined,
    ...over,
  }
}

/** 验证不同类型节点预览生成的摘要文本。 */
describe('卡片上那行结果', () => {
  /** 验证数据帧预览输出带千分位的行列数摘要。 */
  it('帧给行列数，行数带千分位', () => {
    expect(
      headlineOf({
        kind: 'frame',
        rowCount: 12000,
        colCount: 8,
        columns: [],
        indexName: '',
        indexHead: [],
        head: [],
        isRowsTruncated: false,
        isColsTruncated: false,
        provenance: {
          tableCodes: [],
          since: null,
          until: null,
          isTruncated: false,
        },
      }),
    ).toBe('12,000 行 × 8 列')
  })

  /** 验证模型预览输出特征数量摘要。 */
  it('模型给特征个数', () => {
    expect(
      headlineOf({
        kind: 'model',
        algo: 'linear_regression',
        task: 'regression',
        featureKeys: ['a', 'b'],
        targetKey: 'y',
        hyperParams: [],
        isFitted: true,
        isFittedTrimmed: false,
        coefficients: [],
        classes: [],
        intercept: null,
        servingChannel: 'json',
      }),
    ).toBe('2 个特征')
  })

  /** 验证指标摘要按固定顺序最多展示两项。 */
  it('指标最多印两个，按固定顺序取', () => {
    expect(
      headlineOf({
        kind: 'metrics',
        task: 'regression',
        metrics: [
          ['mae', 1],
          ['rmse', 2],
          ['r2', 0.93],
        ],
        pairs: [],
        isPairsTruncated: false,
        isPairsTrimmed: false,
        residualBins: [],
        labels: [],
        matrix: [],
      }),
    ).toBe('R² 0.93 · RMSE 2')
  })

  /** 验证未知预览类型返回空摘要文本。 */
  it('认不出的结果不占那一行', () => {
    expect(headlineOf({ kind: 'unknown', note: '没有摘要' })).toBe('')
  })
})

/** 验证时刻输入模式识别、校验与预设行为。 */
describe('时刻的三种写法', () => {
  /** 验证空值、相对时刻与绝对时刻模式判定。 */
  it('留空、相对、绝对分得清', () => {
    expect(modeOf('')).toBe('blank')
    expect(modeOf('  ')).toBe('blank')
    expect(modeOf('-90d')).toBe('relative')
    expect(modeOf('2026-01-01T00:00:00Z')).toBe('absolute')
  })

  /** 验证相对时刻格式单位校验规则。 */
  it('相对写法认单位，写歪了当场判不合法', () => {
    expect(isRelative('-12h')).toBe(true)
    expect(isRelative('-3mo')).toBe(true)
    expect(isRelative('90d')).toBe(false)
    expect(isRelative('-90')).toBe(false)
  })

  /** 验证切换输入模式时提供的初始默认值。 */
  it('换成相对时给一个能用的初值，另两种给空', () => {
    expect(seedFor('relative')).toBe('-90d')
    expect(seedFor('absolute')).toBe('')
    expect(seedFor('blank')).toBe('')
  })

  /** 验证预设相对时刻列表均通过格式校验。 */
  it('常用档全是合法的相对写法', () => {
    for (const preset of RELATIVE_PRESETS) {
      expect(isRelative(preset.value)).toBe(true)
    }
  })
})

/** 验证表单默认值比较与必填项提示规则。 */
describe('恢复默认与必填', () => {
  /** 验证当前值等于默认值时判定为默认状态。 */
  it('值与默认一致时不给「恢复默认」', () => {
    expect(isDefault(field({ fallback: 20 }), 20)).toBe(true)
    expect(isDefault(field({ fallback: 20 }), 30)).toBe(false)
  })

  /** 验证数组默认值按元素内容进行比较。 */
  it('数组按内容比，不按引用比', () => {
    expect(isDefault(field({ fallback: [] }), [])).toBe(true)
    expect(isDefault(field({ fallback: [] }), ['a'])).toBe(false)
  })

  /** 验证无默认值的必填项为空时返回提示文案。 */
  it('必填且没有默认值时，空着要说出来', () => {
    const required = field({ isRequired: true })

    expect(missingHint(required, '')).toContain('必填项')
    expect(missingHint(required, [])).toContain('必填项')
    expect(missingHint(required, 'x')).toBe('')
  })

  /** 验证具备默认值的必填项留空不触发错误提示。 */
  it('有默认值的必填项留空不报错', () => {
    expect(missingHint(field({ isRequired: true, fallback: 'x' }), '')).toBe('')
  })

  /** 验证非必填项留空不触发错误提示。 */
  it('非必填项留空不报错', () => {
    expect(missingHint(field(), '')).toBe('')
  })
})

/** 验证摘要展示时跳过空值指标。 */
describe('无定义的指标不往卡片上印', () => {
  /** 验证空值指标被跳过并顺延取用后续有效指标。 */
  it('null 的那个跳过，接着取下一个', () => {
    expect(
      headlineOf({
        kind: 'metrics',
        task: 'regression',
        metrics: [
          ['r2', null],
          ['rmse', 2],
          ['mae', 1],
        ],
        pairs: [],
        isPairsTruncated: false,
        isPairsTrimmed: false,
        residualBins: [],
        labels: [],
        matrix: [],
      }),
    ).toBe('RMSE 2 · MAE 1')
  })
})

/** 验证从按端口组织的原始摘要载荷提取卡片摘要。 */
describe('卡片那行数字直接读摘要', () => {
  const FRAME = { kind: 'frame', shape: { rows: 1200, cols: 8 } }

  /** 验证嵌套在端口下的帧摘要可解析出行数与列数。 */
  it('摘要包在端口里也读得出行列数', () => {
    expect(headlineFromPayload({ frame: FRAME })).toBe('1,200 行 × 8 列')
  })

  /** 验证多端口输出选取首个可生成摘要的端口。 */
  it('多路输出取头一路说得出话的', () => {
    expect(
      headlineFromPayload({ model: { kind: 'unknown' }, scored: FRAME }),
    ).toBe('1,200 行 × 8 列')
  })

  /** 验证全部端口均无有效摘要时返回空字符串。 */
  it('一路都说不出话时给空串，卡片就不印这一行', () => {
    expect(headlineFromPayload({})).toBe('')
    expect(headlineFromPayload({ out: { kind: '将来某种' } })).toBe('')
  })
})

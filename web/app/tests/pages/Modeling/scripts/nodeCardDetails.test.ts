/** @fileoverview 验证算子卡片配置与运行结果的解析和呈现行为。 */
import { describe, expect, it } from 'vitest'
import {
  CARD_CONFIG_FIELDS,
  cardConfigOf,
  inputLabelsFor,
  modelTargetFor,
} from '@/pages/Modeling/Canvas/scripts/nodeCardConfig'
import { cardResultsOf } from '@/pages/Modeling/Canvas/scripts/nodeCardResults'
import { backendResults, freshCatalog } from '@/testing/modelingCatalogProbe'
import { fieldsOf } from '@/features/modeling-config/scripts/schemaForm'

/** 算子卡片呈现校验测试组。 */
describe('算子卡片呈现', () => {
  /** 验证全部算子的配置项和结果均可在目录数据上解析。 */
  it('59 个算子的配置项和结果都能在真实目录上解析', async () => {
    const catalog = await freshCatalog()
    expect(Object.keys(CARD_CONFIG_FIELDS).sort()).toEqual(
      catalog.map((one) => one.operator.code).sort(),
    )
    for (const { operator, seed } of catalog) {
      const fields = fieldsOf(operator.config_schema).map((field) => field.key)
      for (const group of CARD_CONFIG_FIELDS[operator.code] ?? []) {
        expect(
          group.split(' ').every((key) => fields.includes(key)),
          operator.code + ': ' + group,
        ).toBe(true)
      }
      expect(
        cardConfigOf(
          {
            id: 'card',
            alias: '',
            operator: operator.code,
            position: { left: 0, top: 0 },
            config: seed,
          },
          operator,
        ).length,
        operator.code,
      ).toBeGreaterThan(0)
    }
    const actual = await backendResults(
      catalog.map(({ operator, seed }) => ({
        code: operator.code,
        config: seed,
        run: true,
      })),
    )
    expect(actual.errors).toEqual([])
    expect(actual.results).toHaveLength(59)
    for (const result of actual.results) {
      const shown = cardResultsOf(
        {
          operator: result.code,
          preview: result.payload,
          report: result.report,
          is_preview_truncated: false,
        },
        result.config,
      )
      expect(shown.facts.length, result.code).toBeGreaterThan(0)
    }
  }, 90000)

  /** 验证多端口输出按具名端口统计且不受字段顺序影响。 */
  it('按具名端口取分母和输出，不受 JSON 的键顺序影响', () => {
    /**
     * 构造指定行数的数据框摘要。
     * @param rows 行数
     */
    const frame = (rows: number) => ({
      kind: 'frame',
      shape: { rows, cols: 2 },
    })
    const split = cardResultsOf(
      {
        operator: 'split_dataset',
        preview: { test: frame(20), train: frame(80) },
        report: null,
        is_preview_truncated: false,
      },
      {},
    )
    expect(split.trainShare).toBe(0.8)
    expect(split.facts).toEqual([
      { label: '训练集', value: '80 行' },
      { label: '测试集', value: '20 行' },
    ])
    const model = cardResultsOf(
      {
        operator: 'regression_model',
        preview: {
          scored: frame(20),
          model: { kind: 'model', feature_keys: ['负荷', '温度'] },
        },
        report: null,
        is_preview_truncated: false,
      },
      {},
    )
    expect(model.facts).toEqual([
      { label: '输入特征', value: '2 列' },
      { label: '测试打分', value: '20 行' },
    ])
  })

  /** 验证缺失维度时不伪造统计值并区分无定义与零值指标。 */
  it('旧摘要缺少大小时保持缺失，可区分无定义与恰好为零的指标', () => {
    expect(
      cardResultsOf(
        {
          operator: 'fill_missing',
          preview: { frame: { kind: 'frame' } },
          report: null,
          is_preview_truncated: true,
        },
        {},
      ).facts,
    ).toEqual([])
    expect(
      cardResultsOf(
        {
          operator: 'regression_metrics',
          preview: {
            metrics: { kind: 'metrics', metrics: { r2: null, rmse: 0 } },
          },
          report: null,
          is_preview_truncated: false,
        },
        {},
      ).facts,
    ).toEqual([
      { label: 'R²', value: '无定义' },
      { label: 'RMSE', value: '0' },
    ])
  })
})

/** 验证未运行时仅从唯一训练切分上游推断目标列。 */
it('未运行时按训练侧的唯一切分读取目标，混合两路时不给出猜测', () => {
  /**
   * 构造示例节点。
   * @param id 节点标识
   * @param operator 算子编码
   * @param config 节点配置
   */
  const node = (
    id: string,
    operator: string,
    config: Record<string, unknown> = {},
  ) => ({ id, operator, config, alias: '', position: { left: 0, top: 0 } })
  /**
   * 构造示例连线。
   * @param from 源节点标识
   * @param fromPort 源端口名
   * @param to 目标节点标识
   * @param toPort 目标端口名
   */
  const edge = (
    from: string,
    fromPort: string,
    to: string,
    toPort: string,
  ) => ({
    id: from + to,
    from_node: from,
    from_port: fromPort,
    to_node: to,
    to_port: toPort,
  })
  const graph = {
    format_version: '1.0',
    nodes: [
      node('split', 'split_dataset', { target_column: '功率' }),
      node('clean', 'standardize'),
      node('model', 'regression_model'),
    ],
    edges: [
      edge('split', 'train', 'clean', 'frame'),
      edge('clean', 'frame', 'model', 'train'),
    ],
  }
  expect(modelTargetFor('model', graph)).toBe('功率')
  expect(modelTargetFor('split', graph)).toBe('')
  expect(inputLabelsFor('model', graph, new Map())).toEqual({
    train: 'standardize',
  })
  graph.edges.push(edge('split', 'test', 'clean', 'right'))
  expect(modelTargetFor('model', graph)).toBe('')
  expect(cardConfigOf(node('unknown', 'unknown'), undefined)).toEqual([])
})

/** 验证缺失值、常量列与截断提示文案及填充统计口径。 */
it('对缺失、常量和截断保留可核对的文案，按报告列范围统计填充值', () => {
  const cells = {
    kind: 'cells',
    zone: 'stats',
    port: 'frame',
    payload: {
      by_column: [
        { key: 'x', changed: 0 },
        { key: 'y', changed: 37 },
      ],
    },
  }
  const frame = {
    kind: 'frame',
    shape: { rows: 70, cols: 2 },
    provenance: { is_truncated: true },
    columns: [
      { key: 'x', dtype: 'number', min: null, max: null, null_ratio: 1 },
      { key: 'y', dtype: 'number', min: 0, max: 0, null_ratio: 0 },
    ],
  }
  const fill = cardResultsOf(
    {
      operator: 'fill_missing',
      preview: { frame },
      report: { blocks: [cells] },
      is_preview_truncated: false,
    },
    {},
  )
  expect(fill.facts[0]).toEqual({
    label: '填补',
    value: '37 格（已记录 2 列）',
  })
  expect(fill.note).toContain('触及行数上限')
  const transform = {
    operator: 'numeric_transform',
    preview: { frame },
    report: null,
    is_preview_truncated: false,
  }
  expect(cardResultsOf(transform, { columns: ['x'] }).facts.at(-1)?.value).toBe(
    '全为空值',
  )
  expect(cardResultsOf(transform, { columns: ['y'] }).facts.at(-1)?.value).toBe(
    '常量 0',
  )
  expect(cardResultsOf(undefined, {}).facts).toEqual([])
})
